import type { OutboxEvent } from "@dramaticer/core";
import type {
	AppendAuditInput,
	RecordWebhookDeliveryInput,
	WebhookEndpointSecretRecord,
} from "../control-plane/types.js";
import type { Telemetry } from "../observability/telemetry.js";
import {
	type SafeOutboundFetchOptions,
	safeOutboundFetch,
} from "../safe-outbound-fetch.js";
import type { WebhookSecretCipher } from "../webhooks/secret-cipher.js";
import { signWebhookPayload } from "./webhook-target.js";

/** worker 需要的控制面端口；只暴露解密投递必需的方法。 */
export interface StoredWebhookPort {
	listWebhookEndpointSecrets(
		orgId: string,
	): Promise<readonly WebhookEndpointSecretRecord[]>;
	recordWebhookDelivery(input: RecordWebhookDeliveryInput): Promise<unknown>;
	/** 可选：统计最近连续失败的投递记录；缺省时自动停用不生效。 */
	countConsecutiveWebhookFailures?(
		orgId: string,
		endpointId: string,
		limit?: number,
	): Promise<number>;
	disableWebhookEndpoint?(orgId: string, id: string): Promise<unknown>;
	appendAudit?(input: AppendAuditInput): Promise<unknown>;
}

export type StoredWebhookFetch = (
	url: string,
	init: RequestInit,
) => Promise<Response>;

export interface StoreWebhookTargetOptions {
	readonly port: StoredWebhookPort;
	readonly cipher: WebhookSecretCipher;
	readonly timeoutMs?: number;
	readonly fetchImpl?: StoredWebhookFetch;
	readonly outbound?: SafeOutboundFetchOptions;
	readonly telemetry?: Telemetry;
	readonly now?: () => number;
	/** 连续失败达到该值后自动停用；默认 10，设为 0 关闭。 */
	readonly failureDisableThreshold?: number;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * 按组织读取持久化 webhook 订阅并逐条投递。
 *
 * 每个端点每次尝试都写一行投递记录（按 endpoint+event 去重累加 attempts）；
 * 有任一失败就抛错，交给 OutboxDispatcher 退避重试或转死信。没有订阅时
 * 视为已投递，避免事件无意义地堆积。
 */
export class StoreWebhookTarget {
	readonly #options: StoreWebhookTargetOptions;
	readonly #fetch: StoredWebhookFetch;
	readonly #timeoutMs: number;
	readonly #now: () => number;
	readonly #failureDisableThreshold: number;

	constructor(options: StoreWebhookTargetOptions) {
		this.#options = options;
		this.#timeoutMs = Math.max(100, options.timeoutMs ?? 10_000);
		this.#failureDisableThreshold = Math.max(
			0,
			options.failureDisableThreshold ?? 10,
		);
		this.#fetch =
			options.fetchImpl ??
			((url, init) =>
				safeOutboundFetch(url, init, {
					timeoutMs: this.#timeoutMs,
					...options.outbound,
				}));
		this.#now = options.now ?? (() => Date.now());
	}

	async deliver(orgId: string, event: OutboxEvent): Promise<void> {
		const targets = await this.#options.port.listWebhookEndpointSecrets(orgId);
		if (targets.length === 0) {
			this.#options.telemetry?.log("info", "webhook 无启用订阅，跳过投递", {
				orgId,
				eventId: event.id,
			});
			return;
		}
		const timestamp = String(Math.floor(this.#now() / 1_000));
		const failures: string[] = [];
		for (const target of targets) {
			try {
				const secret = await this.#options.cipher.decrypt(
					target.secretCiphertext,
					target.secretKeyId,
					{ orgId, endpointId: target.id },
				);
				const response = await this.#fetch(target.url, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"user-agent": "dramaticer-webhook/1",
						"x-dramaticer-event": event.kind,
						"x-dramaticer-event-id": event.id,
						"x-dramaticer-idempotency-key": event.idempotencyKey,
						"x-dramaticer-timestamp": timestamp,
						"x-dramaticer-signature": signWebhookPayload(
							secret,
							timestamp,
							event.payload,
						),
					},
					body: event.payload,
					signal: AbortSignal.timeout(this.#timeoutMs),
				});
				if (!response.ok) {
					const message = `接收方返回 ${response.status}`;
					await this.#record(orgId, target, event, {
						status: "failed",
						lastStatusCode: response.status,
						lastError: message,
					});
					await this.#maybeAutoDisable(orgId, target);
					failures.push(`${target.id}: ${message}`);
					continue;
				}
				await this.#record(orgId, target, event, {
					status: "delivered",
					lastStatusCode: response.status,
					lastError: null,
				});
			} catch (error) {
				const message = errorMessage(error);
				await this.#record(orgId, target, event, {
					status: "failed",
					lastStatusCode: null,
					lastError: message.slice(0, 500),
				});
				await this.#maybeAutoDisable(orgId, target);
				failures.push(`${target.id}: ${message}`);
			}
		}
		if (failures.length > 0) {
			this.#options.telemetry?.recordCounter(
				"webhook_delivery_failed_total",
				1,
				{
					orgId,
				},
			);
			throw new Error(`webhook 投递失败：${failures.join("; ")}`);
		}
		this.#options.telemetry?.recordCounter("webhook_delivery_total", 1, {
			orgId,
		});
	}

	/**
	 * 连续失败事件数达到阈值后停用订阅。通知策略固定为结构化日志 + 指标，
	 * 不额外发送外部消息；恢复必须显式调用 enable 接口。
	 */
	async #maybeAutoDisable(
		orgId: string,
		target: WebhookEndpointSecretRecord,
	): Promise<void> {
		const threshold = this.#failureDisableThreshold;
		if (threshold <= 0) return;
		const port = this.#options.port;
		if (
			port.countConsecutiveWebhookFailures === undefined ||
			port.disableWebhookEndpoint === undefined
		) {
			return;
		}
		try {
			const failures = await port.countConsecutiveWebhookFailures(
				orgId,
				target.id,
				threshold,
			);
			if (failures < threshold) return;
			await port.disableWebhookEndpoint(orgId, target.id);
			await port.appendAudit?.({
				orgId,
				actorType: "system",
				action: "webhook.endpoint.auto_disable",
				targetType: "webhook_endpoint",
				targetId: target.id,
				metadata: { consecutiveFailures: failures, threshold },
			});
			this.#options.telemetry?.recordCounter(
				"webhook_endpoint_auto_disabled_total",
				1,
				{ orgId },
			);
			this.#options.telemetry?.log(
				"warn",
				"webhook 连续投递失败，订阅已自动停用",
				{
					orgId,
					endpointId: target.id,
					consecutiveFailures: failures,
					threshold,
				},
			);
		} catch (error) {
			this.#options.telemetry?.log("warn", "webhook 自动停用检查失败", {
				orgId,
				endpointId: target.id,
				error: errorMessage(error),
			});
		}
	}

	async #record(
		orgId: string,
		target: WebhookEndpointSecretRecord,
		event: OutboxEvent,
		result: {
			readonly status: "delivered" | "failed";
			readonly lastStatusCode: number | null;
			readonly lastError: string | null;
		},
	): Promise<void> {
		try {
			await this.#options.port.recordWebhookDelivery({
				orgId,
				endpointId: target.id,
				eventId: event.id,
				kind: event.kind,
				...result,
			});
		} catch (error) {
			this.#options.telemetry?.log("warn", "webhook 投递记录写入失败", {
				orgId,
				endpointId: target.id,
				eventId: event.id,
				error: errorMessage(error),
			});
		}
	}
}
