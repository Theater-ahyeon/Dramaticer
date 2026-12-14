import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	StoryStore,
	listPendingOutboxEvents,
	markOutboxDelivered,
	rescheduleOutboxEvent,
} from "@dramaticer/core";
import {
	type Telemetry,
	initTelemetryFromEnv,
} from "./observability/telemetry.js";

export interface OutboxWorkerOptions {
	readonly dataDir: string;
	readonly intervalMs?: number;
	readonly leaseMs?: number;
	readonly batchSize?: number;
	readonly telemetry?: Telemetry;
	readonly now?: () => number;
}

export interface OutboxPassResult {
	readonly tenants: number;
	readonly pending: number;
	readonly delivered: number;
	readonly failed: number;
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

/** 单个租户库的 outbox 投递；租约写入 next_attempt_at，进程崩溃后到期重试。 */
export function runOutboxPass(options: OutboxWorkerOptions): OutboxPassResult {
	const telemetry = options.telemetry ?? initTelemetryFromEnv(process.env);
	const now = options.now ?? (() => Date.now());
	const leaseMs = Math.max(1_000, options.leaseMs ?? 60_000);
	const batchSize = Math.max(1, Math.min(options.batchSize ?? 50, 500));
	let tenants = 0;
	let pending = 0;
	let delivered = 0;
	let failed = 0;

	for (const path of tenantDatabasePaths(options.dataDir)) {
		tenants += 1;
		const store = StoryStore.open(path);
		try {
			const events = store.uow.run((ports) =>
				listPendingOutboxEvents(ports.sqlite, {
					limit: batchSize,
					now: new Date(now()).toISOString(),
				}),
			);
			pending += events.length;
			for (const event of events) {
				const claimed = store.uow.run((ports) => {
					rescheduleOutboxEvent(
						ports.sqlite,
						event.id,
						new Date(now() + leaseMs).toISOString(),
					);
					return true;
				});
				if (!claimed) continue;
				try {
					if (event.kind === "webhook") {
						throw new Error("webhook 投递适配器尚未配置");
					}
					store.uow.run((ports) => {
						markOutboxDelivered(ports.sqlite, event.id);
					});
					delivered += 1;
					telemetry.recordCounter("outbox_delivered_total", 1, {
						kind: event.kind,
					});
				} catch (error) {
					failed += 1;
					telemetry.log("warn", "outbox 事件暂未投递", {
						tenant: path,
						eventId: event.id,
						kind: event.kind,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		} finally {
			store.close();
		}
	}
	if (failed > 0) {
		telemetry.recordCounter("outbox_failed_total", failed);
	}
	return { tenants, pending, delivered, failed };
}

export interface WorkerCliOptions {
	readonly dataDir: string;
	readonly once: boolean;
	readonly intervalMs: number;
	readonly leaseMs: number;
}

export function parseWorkerArgs(argv: readonly string[]): WorkerCliOptions {
	let dataDir = process.env.DRAMATICER_DATA_DIR ?? "";
	let once = false;
	let intervalMs = 5_000;
	let leaseMs = 60_000;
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
		else if (arg === "--help" || arg === "-h") {
			throw new Error(
				"用法：dramaticer-worker --data-dir <dir> [--once] [--interval-ms 5000] [--lease-ms 60000]",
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
	return { dataDir: resolve(dataDir), once, intervalMs, leaseMs };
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
			const result = runOutboxPass({
				dataDir: options.dataDir,
				leaseMs: options.leaseMs,
				telemetry,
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
