import { resolve } from "node:path";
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
	type PgPool,
	applyControlPlaneMigrations,
	createPgPoolFromEnv,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
} from "./control-plane/index.js";
import { checkDataDirectory } from "./data-directory-guard.js";
import { runObjectGcPass } from "./jobs/object-gc.js";
import {
	OutboxDispatcher,
	type OutboxDispatcherPort,
} from "./jobs/outbox-dispatcher.js";
import { tenantDatabasePaths, tenantOrgId } from "./jobs/tenant-paths.js";
import { StoreWebhookTarget } from "./jobs/webhook-store-target.js";
import type { StoredWebhookPort } from "./jobs/webhook-store-target.js";
import {
	WebhookDispatchTarget,
	type WebhookTargetOptions,
} from "./jobs/webhook-target.js";
import {
	type Telemetry,
	initTelemetryFromEnv,
} from "./observability/telemetry.js";
import { createObjectStoreFromEnv } from "./storage/create-from-env.js";
import {
	type WebhookSecretCipher,
	createWebhookSecretCipherFromEnv,
} from "./webhooks/secret-cipher.js";

export interface StoredWebhookOptions {
	readonly port: StoredWebhookPort;
	readonly cipher: WebhookSecretCipher;
	/** 连续失败达到该值自动停用；0 关闭，默认 10。 */
	readonly failureDisableThreshold?: number;
}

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
	/** 优先使用控制面持久化订阅（按组织），与环境变量接收方二选一。 */
	readonly storedWebhook?: StoredWebhookOptions;
}

export interface OutboxPassResult {
	readonly tenants: number;
	readonly scanned: number;
	readonly delivered: number;
	readonly retried: number;
	readonly deadLettered: number;
	readonly skipped: number;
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
	const storedWebhook =
		options.storedWebhook === undefined
			? null
			: new StoreWebhookTarget({
					port: options.storedWebhook.port,
					cipher: options.storedWebhook.cipher,
					...(options.storedWebhook.failureDisableThreshold === undefined
						? {}
						: {
								failureDisableThreshold:
									options.storedWebhook.failureDisableThreshold,
							}),
					telemetry,
				});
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
			const orgId = tenantOrgId(path);
			const target =
				storedWebhook !== null && orgId !== null
					? {
							deliver: (event: OutboxEvent) =>
								event.kind === "webhook"
									? storedWebhook.deliver(orgId, event)
									: undefined,
						}
					: {
							deliver: (event: OutboxEvent) =>
								deliverTenantEvent(event, webhook),
						};
			const dispatcher = new OutboxDispatcher({
				port: tenantOutboxPort(store),
				target,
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

export type WorkerTask = "outbox" | "gc";

export interface WorkerCliOptions {
	readonly dataDir: string;
	readonly task: WorkerTask;
	readonly once: boolean;
	readonly intervalMs: number;
	readonly leaseMs: number;
	readonly maxAttempts: number;
	readonly webhook: WebhookTargetOptions | null;
	readonly gcGraceMs: number;
	readonly gcBatchSize: number;
	readonly objectStoreKind: "local" | "s3";
}

const DEFAULT_GC_GRACE_MS = 24 * 60 * 60 * 1_000;

export function parseWorkerArgs(argv: readonly string[]): WorkerCliOptions {
	let dataDir = process.env.DRAMATICER_DATA_DIR ?? "";
	let task: WorkerTask = "outbox";
	let once = false;
	let intervalMs = 5_000;
	let leaseMs = 60_000;
	let maxAttempts = 5;
	let gcGraceMs = Number(
		process.env.DRAMATICER_OBJECT_GC_GRACE_MS ?? DEFAULT_GC_GRACE_MS,
	);
	let gcBatchSize = 100;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		const next = (): string => {
			const value = argv[index + 1];
			if (value === undefined) throw new Error(`${arg} 缺少参数值`);
			index += 1;
			return value;
		};
		if (arg === "--data-dir") dataDir = next();
		else if (arg === "--task") {
			const value = next();
			if (value !== "outbox" && value !== "gc") {
				throw new Error("--task 只能是 outbox 或 gc");
			}
			task = value;
		} else if (arg === "--once") once = true;
		else if (arg === "--interval-ms") intervalMs = Number(next());
		else if (arg === "--lease-ms") leaseMs = Number(next());
		else if (arg === "--max-attempts") maxAttempts = Number(next());
		else if (arg === "--gc-grace-ms") gcGraceMs = Number(next());
		else if (arg === "--gc-batch-size") gcBatchSize = Number(next());
		else if (arg === "--help" || arg === "-h") {
			throw new Error(
				"用法：dramaticer-worker --data-dir <dir> [--task outbox|gc] [--once] [--interval-ms 5000] [--lease-ms 60000] [--max-attempts 5] [--gc-grace-ms 86400000] [--gc-batch-size 100]",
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
	if (!Number.isSafeInteger(gcGraceMs) || gcGraceMs < 0) {
		throw new Error("--gc-grace-ms 必须是非负整数");
	}
	if (!Number.isInteger(gcBatchSize) || gcBatchSize < 1) {
		throw new Error("--gc-batch-size 必须是 >= 1 的整数");
	}
	const webhookUrl = process.env.DRAMATICER_WEBHOOK_URL;
	const webhookSecret = process.env.DRAMATICER_WEBHOOK_SECRET;
	let webhook: WebhookTargetOptions | null = null;
	if (task === "outbox") {
		if ((webhookUrl === undefined) !== (webhookSecret === undefined)) {
			throw new Error(
				"DRAMATICER_WEBHOOK_URL 与 DRAMATICER_WEBHOOK_SECRET 必须同时设置",
			);
		}
		webhook =
			webhookUrl === undefined || webhookSecret === undefined
				? null
				: {
						endpoints: [{ url: webhookUrl, secret: webhookSecret }],
						outbound: {
							allowPrivateNetworks:
								process.env.DRAMATICER_WEBHOOK_ALLOW_PRIVATE === "true",
						},
					};
	}
	return {
		dataDir: resolve(dataDir),
		task,
		once,
		intervalMs,
		leaseMs,
		maxAttempts,
		webhook,
		gcGraceMs,
		gcBatchSize,
		objectStoreKind:
			process.env.DRAMATICER_OBJECT_STORE?.toLowerCase() === "s3"
				? "s3"
				: "local",
	};
}

function webhookFailureThreshold(env: NodeJS.ProcessEnv): number {
	const raw = env.DRAMATICER_WEBHOOK_FAILURE_DISABLE_THRESHOLD;
	if (raw === undefined || raw.trim() === "") return 10;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 0) {
		throw new Error(
			"DRAMATICER_WEBHOOK_FAILURE_DISABLE_THRESHOLD 必须是非负整数（0 关闭）",
		);
	}
	return value;
}

async function createStoredWebhookRuntime(telemetry: Telemetry): Promise<{
	readonly options: StoredWebhookOptions;
	close(): Promise<void>;
} | null> {
	const pool = createPgPoolFromEnv(process.env);
	const cipher = createWebhookSecretCipherFromEnv(process.env);
	if (pool === null || cipher === null) {
		await pool?.end?.();
		if (pool !== null) {
			telemetry.log(
				"warn",
				"未配置 DRAMATICER_WEBHOOK_SECRET_KEYS，webhook 订阅不可投递",
			);
		}
		return null;
	}
	try {
		const database = createPostgresControlPlaneDatabase(pool);
		if (process.env.DRAMATICER_DB_MIGRATE !== "off") {
			await applyControlPlaneMigrations(database);
		}
		const store = createPostgresControlPlaneStore(database);
		telemetry.log("info", "webhook 使用控制面持久化订阅", {
			source: "postgres",
		});
		return {
			options: {
				port: store,
				cipher,
				failureDisableThreshold: webhookFailureThreshold(process.env),
			},
			close: async () => {
				await pool.end?.();
			},
		};
	} catch (error) {
		await pool.end?.();
		throw error;
	}
}

async function runOutboxTask(options: WorkerCliOptions): Promise<void> {
	const telemetry = initTelemetryFromEnv(process.env);
	checkDataDirectory(options.dataDir, {
		onWarning: (message, details) => {
			telemetry.log("warn", message, {
				dataDir: details.path,
				filesystem: details.filesystem,
				mountPoint: details.mountPoint,
			});
		},
	});
	const stored = await createStoredWebhookRuntime(telemetry);
	telemetry.log("info", "outbox worker 启动", {
		dataDir: options.dataDir,
		once: options.once,
		intervalMs: options.intervalMs,
		webhookSource: stored === null ? "env" : "store",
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
				...(stored === null ? {} : { storedWebhook: stored.options }),
			});
			telemetry.log("info", "outbox 扫描完成", { ...result });
			if (options.once) break;
			await waitForInterval(options.intervalMs, () => stopping);
		} while (!stopping);
	} finally {
		await stored?.close();
		await telemetry.close();
	}
}

async function runGcTask(options: WorkerCliOptions): Promise<void> {
	const telemetry = initTelemetryFromEnv(process.env);
	checkDataDirectory(options.dataDir, {
		onWarning: (message, details) => {
			telemetry.log("warn", message, {
				dataDir: details.path,
				filesystem: details.filesystem,
				mountPoint: details.mountPoint,
			});
		},
	});
	const objects = createObjectStoreFromEnv(
		options.objectStoreKind,
		process.env,
		options.dataDir,
	);
	telemetry.log("info", "对象 GC worker 启动", {
		dataDir: options.dataDir,
		once: options.once,
		intervalMs: options.intervalMs,
		graceMs: options.gcGraceMs,
	});
	let stopping = false;
	const stop = (): void => {
		stopping = true;
	};
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		do {
			const result = await runObjectGcPass({
				dataDir: options.dataDir,
				objects,
				graceMs: options.gcGraceMs,
				batchSize: options.gcBatchSize,
				telemetry,
			});
			telemetry.log("info", "对象 GC 扫描完成", { ...result });
			if (options.once) break;
			await waitForInterval(options.intervalMs, () => stopping);
		} while (!stopping);
	} finally {
		await telemetry.close();
	}
}

async function waitForInterval(
	intervalMs: number,
	stopped: () => boolean,
): Promise<void> {
	const deadline = Date.now() + intervalMs;
	while (!stopped() && Date.now() < deadline) {
		await new Promise((resolveSleep) => setTimeout(resolveSleep, 100));
	}
}

async function main(): Promise<void> {
	const options = parseWorkerArgs(process.argv.slice(2));
	if (options.task === "gc") {
		await runGcTask(options);
		return;
	}
	await runOutboxTask(options);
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
