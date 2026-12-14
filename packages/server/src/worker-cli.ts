import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	type OutboxEvent,
	StoryStore,
	claimOutboxEvent,
	listPendingOutboxEvents,
	markOutboxDeadLettered,
	markOutboxDelivered,
	rescheduleOutboxEvent,
} from "@dramaticer/core";
import {
	OutboxDispatcher,
	type OutboxDispatcherPort,
} from "./jobs/outbox-dispatcher.js";
import {
	WebhookDispatchTarget,
	type WebhookTargetOptions,
} from "./jobs/webhook-target.js";
import {
	type Telemetry,
	initTelemetryFromEnv,
} from "./observability/telemetry.js";

export interface OutboxWorkerOptions {
	readonly dataDir: string;
	readonly intervalMs?: number;
	readonly leaseMs?: number;
	readonly batchSize?: number;
	readonly maxAttempts?: number;
	readonly telemetry?: Telemetry;
	readonly now?: () => number;
	/** 配置后 `kind=webhook` 的事件 POST 到接收方；未配置则按投递失败重试。 */
	readonly webhook?: WebhookTargetOptions;
}

export interface OutboxPassResult {
	readonly tenants: number;
	readonly scanned: number;
	readonly delivered: number;
	readonly retried: number;
	readonly deadLettered: number;
	readonly skipped: number;
}

function tenantDatabasePaths(dataDir: string): readonly string[] {
	const tenantsDir = join(dataDir, "tenants");
	if (!existsSync(tenantsDir)) return [];
	const paths: string[] = [];
	for (const entry of readdirSync(tenantsDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const path = join(tenantsDir, entry.name, "story.sqlite");
		if (existsSync(path)) paths.push(path);
	}
	return paths;
}

/** 把租户库的 outbox API 包成派发器端口；claim 防止多 worker 重复投递。 */
function tenantOutboxPort(store: StoryStore): OutboxDispatcherPort {
	return {
		listPending: ({ limit, now }) =>
			store.uow.run((ports) =>
				listPendingOutboxEvents(ports.sqlite, { limit, now }),
			),
		markDelivered: (id, deliveredAt) => {
			store.uow.run((ports) => {
				markOutboxDelivered(ports.sqlite, id, deliveredAt);
			});
		},
		reschedule: (id, nextAttemptAt, lastError) => {
			store.uow.run((ports) => {
				rescheduleOutboxEvent(ports.sqlite, id, nextAttemptAt, lastError);
			});
		},
		deadLetter: (id, lastError, deadLetteredAt) => {
			store.uow.run((ports) => {
				markOutboxDeadLettered(ports.sqlite, id, lastError, deadLetteredAt);
			});
		},
		claim: (id, leaseUntil) =>
			store.uow.run((ports) => claimOutboxEvent(ports.sqlite, id, leaseUntil)),
	};
}

function deliverTenantEvent(
	event: OutboxEvent,
	webhook: WebhookDispatchTarget | null,
): void | Promise<void> {
	if (event.kind === "webhook") {
		if (webhook === null) throw new Error("webhook 投递适配器尚未配置");
		return webhook.deliver(event);
	}
}

/** 单个租户库的 outbox 投递；租约写入 next_attempt_at，进程崩溃后到期重试。 */
export async function runOutboxPass(
	options: OutboxWorkerOptions,
): Promise<OutboxPassResult> {
	const telemetry = options.telemetry ?? initTelemetryFromEnv(process.env);
	const now = options.now ?? (() => Date.now());
	const leaseMs = Math.max(1_000, options.leaseMs ?? 60_000);
	const batchSize = Math.max(1, Math.min(options.batchSize ?? 50, 500));
	const webhook =
		options.webhook === undefined
			? null
			: new WebhookDispatchTarget(options.webhook);
	const totals = {
		tenants: 0,
		scanned: 0,
		delivered: 0,
		retried: 0,
		deadLettered: 0,
		skipped: 0,
	};

	for (const path of tenantDatabasePaths(options.dataDir)) {
		const store = StoryStore.open(path);
		try {
			const dispatcher = new OutboxDispatcher({
				port: tenantOutboxPort(store),
				target: {
					deliver: (event) => deliverTenantEvent(event, webhook),
				},
				telemetry,
				now,
				batchSize,
				leaseMs,
				...(options.maxAttempts === undefined
					? {}
					: { maxAttempts: options.maxAttempts }),
			});
			const summary = await dispatcher.dispatchOnce();
			totals.tenants += 1;
			totals.scanned += summary.scanned;
			totals.delivered += summary.delivered;
			totals.retried += summary.retried;
			totals.deadLettered += summary.deadLettered;
			totals.skipped += summary.skipped;
		} finally {
			store.close();
		}
	}
	return totals;
}

export interface WorkerCliOptions {
	readonly dataDir: string;
	readonly once: boolean;
	readonly intervalMs: number;
	readonly leaseMs: number;
	readonly maxAttempts: number;
	readonly webhook: WebhookTargetOptions | null;
}

export function parseWorkerArgs(argv: readonly string[]): WorkerCliOptions {
	let dataDir = process.env.DRAMATICER_DATA_DIR ?? "";
	let once = false;
	let intervalMs = 5_000;
	let leaseMs = 60_000;
	let maxAttempts = 5;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const next = (): string => {
			const value = argv[index + 1];
			if (value === undefined) throw new Error(`${arg} 缺少参数值`);
			index += 1;
			return value;
		};
		if (arg === "--data-dir") dataDir = next();
		else if (arg === "--once") once = true;
		else if (arg === "--interval-ms") intervalMs = Number(next());
		else if (arg === "--lease-ms") leaseMs = Number(next());
		else if (arg === "--max-attempts") maxAttempts = Number(next());
		else if (arg === "--help" || arg === "-h") {
			throw new Error(
				"用法：dramaticer-worker --data-dir <dir> [--once] [--interval-ms 5000] [--lease-ms 60000] [--max-attempts 5]",
			);
		} else {
			throw new Error(`未知参数：${arg}`);
		}
	}
	if (dataDir.trim().length === 0) {
		throw new Error("必须通过 --data-dir 或 DRAMATICER_DATA_DIR 指定数据目录");
	}
	if (!Number.isFinite(intervalMs) || intervalMs < 100) {
		throw new Error("--interval-ms 必须 >= 100");
	}
	if (!Number.isFinite(leaseMs) || leaseMs < 1_000) {
		throw new Error("--lease-ms 必须 >= 1000");
	}
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
		throw new Error("--max-attempts 必须是 >= 1 的整数");
	}
	const webhookUrl = process.env.DRAMATICER_WEBHOOK_URL;
	const webhookSecret = process.env.DRAMATICER_WEBHOOK_SECRET;
	if ((webhookUrl === undefined) !== (webhookSecret === undefined)) {
		throw new Error(
			"DRAMATICER_WEBHOOK_URL 与 DRAMATICER_WEBHOOK_SECRET 必须同时设置",
		);
	}
	const webhook =
		webhookUrl === undefined || webhookSecret === undefined
			? null
			: {
					endpoints: [{ url: webhookUrl, secret: webhookSecret }],
					outbound: {
						allowPrivateNetworks:
							process.env.DRAMATICER_WEBHOOK_ALLOW_PRIVATE === "true",
					},
				};
	return {
		dataDir: resolve(dataDir),
		once,
		intervalMs,
		leaseMs,
		maxAttempts,
		webhook,
	};
}

async function main(): Promise<void> {
	const options = parseWorkerArgs(process.argv.slice(2));
	const telemetry = initTelemetryFromEnv(process.env);
	telemetry.log("info", "outbox worker 启动", {
		dataDir: options.dataDir,
		once: options.once,
		intervalMs: options.intervalMs,
	});
	let stopping = false;
	const stop = (): void => {
		stopping = true;
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		do {
			const result = await runOutboxPass({
				dataDir: options.dataDir,
				leaseMs: options.leaseMs,
				maxAttempts: options.maxAttempts,
				telemetry,
				...(options.webhook === null ? {} : { webhook: options.webhook }),
			});
			telemetry.log("info", "outbox 扫描完成", { ...result });
			if (options.once) break;
			const deadline = Date.now() + options.intervalMs;
			while (!stopping && Date.now() < deadline) {
				await new Promise((resolveSleep) => setTimeout(resolveSleep, 100));
			}
		} while (!stopping);
	} finally {
		await telemetry.close();
	}
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
	await main().catch((error: unknown) => {
		process.stderr.write(
			`worker 启动失败：${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	});
}
