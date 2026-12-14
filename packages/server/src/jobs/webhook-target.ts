import { createHmac } from "node:crypto";
import type { OutboxEvent } from "@dramaticer/core";
import {
	type SafeOutboundFetchOptions,
	safeOutboundFetch,
} from "../safe-outbound-fetch.js";
import type { OutboxDispatchTarget } from "./outbox-dispatcher.js";

export interface WebhookEndpoint {
	readonly url: string;
	readonly secret: string;
	readonly enabled?: boolean;
}

export type WebhookFetch = (
	url: string,
	init: RequestInit,
) => Promise<Response>;

export interface WebhookTargetOptions {
	readonly endpoints: readonly WebhookEndpoint[];
	readonly timeoutMs?: number;
	/** 测试或本机集成场景可注入；默认走抗 SSRF 的 safeOutboundFetch。 */
	readonly fetchImpl?: WebhookFetch;
	readonly outbound?: SafeOutboundFetchOptions;
	readonly now?: () => number;
}

/** `sha256=<hex>`，签名内容为 `<timestamp>.<body>`，与接收方约定一致。 */
export function signWebhookPayload(
	secret: string,
	timestamp: string,
	body: string,
): string {
	return `sha256=${createHmac("sha256", secret)
		.update(`${timestamp}.${body}`)
		.digest("hex")}`;
}

function parseEndpoint(endpoint: WebhookEndpoint): URL {
	const url = new URL(endpoint.url);
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`webhook 地址仅支持 http/https：${endpoint.url}`);
	}
	if (endpoint.secret.trim().length === 0) {
		throw new Error("webhook 密钥不能为空");
	}
	return url;
}

/** 把 outbox 事件 POST 到已配置的 webhook，附带时间戳与 HMAC 签名。 */
export class WebhookDispatchTarget implements OutboxDispatchTarget {
	readonly #endpoints: readonly { url: string; secret: string }[];
	readonly #timeoutMs: number;
	readonly #fetch: WebhookFetch;
	readonly #outbound: SafeOutboundFetchOptions;
	readonly #now: () => number;

	constructor(options: WebhookTargetOptions) {
		if (options.endpoints.length === 0) {
			throw new Error("webhook 至少需要一个接收方");
		}
		this.#endpoints = options.endpoints
			.filter((endpoint) => endpoint.enabled !== false)
			.map((endpoint) => ({
				url: parseEndpoint(endpoint).toString(),
				secret: endpoint.secret,
			}));
		if (this.#endpoints.length === 0) {
			throw new Error("webhook 没有启用的接收方");
		}
		this.#timeoutMs = Math.max(100, options.timeoutMs ?? 10_000);
		this.#fetch =
			options.fetchImpl ??
			((url, init) => safeOutboundFetch(url, init, this.#outbound));
		this.#outbound = {
			timeoutMs: this.#timeoutMs,
			...options.outbound,
		};
		this.#now = options.now ?? (() => Date.now());
	}

	async deliver(event: OutboxEvent): Promise<void> {
		const timestamp = String(Math.floor(this.#now() / 1_000));
		const body = event.payload;
		for (const endpoint of this.#endpoints) {
			const signature = signWebhookPayload(endpoint.secret, timestamp, body);
			const response = await this.#fetch(endpoint.url, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"user-agent": "dramaticer-webhook/1",
					"x-dramaticer-event": event.kind,
					"x-dramaticer-event-id": event.id,
					"x-dramaticer-idempotency-key": event.idempotencyKey,
					"x-dramaticer-timestamp": timestamp,
					"x-dramaticer-signature": signature,
				},
				body,
				signal: AbortSignal.timeout(this.#timeoutMs),
			});
			if (!response.ok) {
				throw new Error(
					`webhook 接收方返回 ${response.status}：${endpoint.url}`,
				);
			}
		}
	}
}
