import { randomBytes, randomUUID } from "node:crypto";
import { accessSync, constants as fsConstants, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { V1Ready } from "@dramaticer/protocol";
import { createPostgresLoginRateLimiter } from "../auth-rate-limit-pg.js";
import { type LoginRateLimiter, createLoginRateLimiter } from "../auth.js";
import {
	ControlPlaneAuth,
	type ControlPlaneStore,
	ControlPlaneTenantResolver,
	type PgPoolLike,
	applyControlPlaneMigrations,
	createInMemoryControlPlaneStore,
	createPgPoolFromEnv,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
	createTokenSigner,
} from "../control-plane/index.js";
import { checkDataDirectory } from "../data-directory-guard.js";
import { TenantStoryService } from "../data-plane/story-service.js";
import { InMemoryJobQueue, type JobQueue } from "../jobs/queue.js";
import {
	type Telemetry,
	initTelemetryFromEnv,
} from "../observability/telemetry.js";
import { createObjectStoreFromEnv } from "../storage/create-from-env.js";
import type { ObjectStore } from "../storage/object-store.js";
import {
	type WebhookSecretCipher,
	createWebhookSecretCipherFromEnv,
} from "../webhooks/secret-cipher.js";
import { createPostgresIdempotencyStore } from "./idempotency-pg.js";
import {
	type IdempotencyStore,
	InMemoryIdempotencyStore,
} from "./idempotency.js";

export interface V1RuntimeOptions {
	readonly dataDir: string;
	readonly store?: ControlPlaneStore;
	/** 测试或宿主自建的连接池；缺省时按 `DRAMATICER_DATABASE_URL` 创建。 */
	readonly databasePool?: PgPoolLike;
	readonly tokenSecret?: string;
	readonly telemetry?: Telemetry;
	readonly objectStore?: ObjectStore;
	readonly queue?: JobQueue;
	readonly idempotency?: IdempotencyStore;
	readonly loginLimiter?: LoginRateLimiter;
	readonly webhookSecrets?: WebhookSecretCipher | null;
	readonly version?: string;
	readonly now?: () => number;
	readonly maxJsonBodyBytes?: number;
	readonly maxAssetBytes?: number;
	/** 租户对象总字节上限；0 或未配置表示不限制。 */
	readonly maxStorageBytes?: number;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly objectStoreKind?: "local" | "s3";
}

export interface V1Runtime {
	readonly dataDir: string;
	readonly version: string;
	readonly startedAt: number;
	readonly maxJsonBodyBytes: number;
	readonly maxAssetBytes: number;
	readonly maxStorageBytes: number;
	readonly allowRegistration: boolean;
	readonly store: ControlPlaneStore;
	readonly auth: ControlPlaneAuth;
	readonly tenants: ControlPlaneTenantResolver;
	readonly stories: TenantStoryService;
	readonly objects: ObjectStore;
	readonly telemetry: Telemetry;
	readonly queue: JobQueue;
	readonly idempotency: IdempotencyStore;
	readonly loginLimiter: LoginRateLimiter;
	readonly webhookSecrets: WebhookSecretCipher | null;
	/** 首次使用时执行控制面迁移并探测连接；内存控制面为无操作。 */
	initialize(): Promise<void>;
	ready(): Promise<V1Ready>;
	close(): Promise<void>;
}

/** 组装 v1 运行时；本地默认内存控制面 + 本地对象存储 + 进程内队列。 */
export function createV1Runtime(options: V1RuntimeOptions): V1Runtime {
	const env = options.env ?? process.env;
	const dataDir = resolve(options.dataDir);
	const now = options.now ?? (() => Date.now());
	const telemetry =
		options.telemetry ??
		initTelemetryFromEnv(env, { now, serviceName: "dramaticer" });
	// SQLite 在 NFS/CIFS 上锁语义不可靠：启动即识别，默认告警，严格模式拒绝启动。
	checkDataDirectory(dataDir, {
		env,
		onWarning: (message, details) => {
			telemetry.log("warn", message, {
				dataDir: details.path,
				filesystem: details.filesystem,
				mountPoint: details.mountPoint,
				strict: details.strict,
			});
		},
	});
	mkdirSync(dataDir, { recursive: true });
	const pool =
		options.store === undefined
			? (options.databasePool ?? createPgPoolFromEnv(env))
			: null;
	const database =
		pool === null ? null : createPostgresControlPlaneDatabase(pool);
	const controlPlaneStore =
		options.store ??
		(database === null
			? createInMemoryControlPlaneStore()
			: createPostgresControlPlaneStore(database));
	const runMigrations = env.DRAMATICER_DB_MIGRATE !== "off";
	let databaseReady: Promise<void> | null = null;
	const initialize = (): Promise<void> => {
		if (options.store !== undefined || database === null) {
			return Promise.resolve();
		}
		if (databaseReady === null) {
			databaseReady = (async () => {
				if (runMigrations) {
					await applyControlPlaneMigrations(database);
				} else {
					await database.query("SELECT 1");
				}
				telemetry.log("info", "控制面数据库已就绪", {
					driver: "postgres",
					migrations: runMigrations ? "applied" : "skipped",
				});
			})().catch((error: unknown) => {
				databaseReady = null;
				telemetry.log("error", "控制面数据库初始化失败", {
					error: error instanceof Error ? error.message : String(error),
				});
				throw error;
			});
		}
		return databaseReady;
	};
	const tokenSecret = options.tokenSecret ?? env.DRAMATICER_SESSION_SECRET;
	if (tokenSecret === undefined || tokenSecret.length < 32) {
		telemetry.log(
			"warn",
			"未配置 DRAMATICER_SESSION_SECRET，使用进程内临时会话密钥（重启后令牌失效）",
		);
	}
	const signer = createTokenSigner({
		secret: tokenSecret ?? `local-${cryptoRandomSecret()}`,
		now,
	});
	const auth = new ControlPlaneAuth({ store: controlPlaneStore, signer, now });
	const tenants = new ControlPlaneTenantResolver({
		store: controlPlaneStore,
		dataDir,
	});
	const objectKind =
		options.objectStoreKind ??
		(env.DRAMATICER_OBJECT_STORE?.toLowerCase() === "s3" ? "s3" : "local");
	const objects =
		options.objectStore ?? createObjectStoreFromEnv(objectKind, env, dataDir);
	const maxStorageBytes =
		options.maxStorageBytes ??
		nonNegativeInteger(env.DRAMATICER_TENANT_STORAGE_BYTES, 0);
	const stories = new TenantStoryService({
		tenants,
		objects,
		maxStorageBytes,
		instanceId: env.DRAMATICER_INSTANCE_ID ?? randomUUID(),
		writerLeaseTtlMs: nonNegativeInteger(
			env.DRAMATICER_TENANT_WRITER_LEASE_MS,
			30_000,
		),
		onUploadRollback: ({ storageKey, sha256, cleaned, error }) => {
			telemetry.log(cleaned ? "info" : "warn", "上传对象回滚", {
				storageKey,
				sha256,
				cleaned,
				error: error instanceof Error ? error.message : String(error),
			});
		},
	});
	const queue =
		options.queue ??
		new InMemoryJobQueue({
			now,
		});
	const idempotency =
		options.idempotency ??
		(database === null
			? new InMemoryIdempotencyStore({ now })
			: createPostgresIdempotencyStore(database, { now }));
	const loginLimiter =
		options.loginLimiter ??
		(database === null
			? createLoginRateLimiter({ now })
			: createPostgresLoginRateLimiter(database, { now }));
	const webhookSecrets =
		options.webhookSecrets === undefined
			? createWebhookSecretCipherFromEnv(env)
			: options.webhookSecrets;
	const version = options.version ?? env.DRAMATICER_VERSION ?? "0.1.0";
	const startedAt = now();
	let closed = false;

	return {
		dataDir,
		version,
		startedAt,
		maxJsonBodyBytes: options.maxJsonBodyBytes ?? 1_048_576,
		maxAssetBytes: options.maxAssetBytes ?? 25_000_000,
		maxStorageBytes,
		allowRegistration: env.DRAMATICER_ALLOW_REGISTRATION !== "false",
		store: controlPlaneStore,
		auth,
		tenants,
		stories,
		objects,
		telemetry,
		queue,
		idempotency,
		loginLimiter,
		webhookSecrets,
		initialize,
		async ready(): Promise<V1Ready> {
			const checks: { name: string; ok: boolean; detail?: string }[] = [];
			try {
				await initialize();
				await controlPlaneStore.getOrg("__ready_probe__");
				checks.push({ name: "control_plane", ok: true });
			} catch (error) {
				checks.push({
					name: "control_plane",
					ok: false,
					detail: error instanceof Error ? error.message : String(error),
				});
			}
			try {
				await objects.list("__ready_probe__", { limit: 1 });
				checks.push({ name: "object_store", ok: true });
			} catch (error) {
				checks.push({
					name: "object_store",
					ok: false,
					detail: error instanceof Error ? error.message : String(error),
				});
			}
			try {
				accessSync(dataDir, fsConstants.W_OK);
				checks.push({ name: "data_dir", ok: true });
			} catch (error) {
				checks.push({
					name: "data_dir",
					ok: false,
					detail: error instanceof Error ? error.message : String(error),
				});
			}
			return {
				status: checks.every((check) => check.ok) ? "ready" : "degraded",
				checks,
			};
		},
		async close(): Promise<void> {
			if (closed) return;
			closed = true;
			await stories.close();
			await telemetry.close();
			queue.close();
			await pool?.end?.();
		},
	};
}

function cryptoRandomSecret(): string {
	return randomBytes(48).toString("base64url");
}

function nonNegativeInteger(
	value: string | undefined,
	fallback: number,
): number {
	if (value === undefined || value.trim() === "") return fallback;
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed < 0) {
		throw new Error("DRAMATICER_TENANT_STORAGE_BYTES 必须是非负整数");
	}
	return parsed;
}
