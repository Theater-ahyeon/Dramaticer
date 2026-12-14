import { randomBytes } from "node:crypto";
import { accessSync, constants as fsConstants, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { V1Ready } from "@dramaticer/protocol";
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
import { TenantStoryService } from "../data-plane/story-service.js";
import { InMemoryJobQueue, type JobQueue } from "../jobs/queue.js";
import {
	type Telemetry,
	initTelemetryFromEnv,
} from "../observability/telemetry.js";
import { LocalObjectStore, type ObjectStore } from "../storage/object-store.js";
import { S3ObjectStore } from "../storage/s3-object-store.js";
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
	readonly version?: string;
	readonly now?: () => number;
	readonly maxJsonBodyBytes?: number;
	readonly maxAssetBytes?: number;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly objectStoreKind?: "local" | "s3";
}

export interface V1Runtime {
	readonly dataDir: string;
	readonly version: string;
	readonly startedAt: number;
	readonly maxJsonBodyBytes: number;
	readonly maxAssetBytes: number;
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
	/** 首次使用时执行控制面迁移并探测连接；内存控制面为无操作。 */
	initialize(): Promise<void>;
	ready(): Promise<V1Ready>;
	close(): Promise<void>;
}

function createObjectStore(
	kind: "local" | "s3",
	env: Readonly<Record<string, string | undefined>>,
	dataDir: string,
): ObjectStore {
	if (kind === "s3") {
		const endpoint = env.DRAMATICER_S3_ENDPOINT;
		const bucket = env.DRAMATICER_S3_BUCKET;
		const region = env.DRAMATICER_S3_REGION ?? "us-east-1";
		const accessKeyId = env.DRAMATICER_S3_ACCESS_KEY_ID;
		const secretAccessKey = env.DRAMATICER_S3_SECRET_ACCESS_KEY;
		if (
			endpoint === undefined ||
			bucket === undefined ||
			accessKeyId === undefined ||
			secretAccessKey === undefined
		) {
			throw new Error(
				"S3 对象存储需要 DRAMATICER_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY",
			);
		}
		return new S3ObjectStore({
			endpoint,
			bucket,
			region,
			accessKeyId,
			secretAccessKey,
			...(env.DRAMATICER_S3_SESSION_TOKEN === undefined
				? {}
				: { sessionToken: env.DRAMATICER_S3_SESSION_TOKEN }),
			forcePathStyle: env.DRAMATICER_S3_FORCE_PATH_STYLE !== "false",
		});
	}
	return new LocalObjectStore(
		env.DRAMATICER_OBJECT_DIR ?? join(dataDir, "objects"),
	);
}

/** 组装 v1 运行时；本地默认内存控制面 + 本地对象存储 + 进程内队列。 */
export function createV1Runtime(options: V1RuntimeOptions): V1Runtime {
	const env = options.env ?? process.env;
	const dataDir = resolve(options.dataDir);
	mkdirSync(dataDir, { recursive: true });
	const now = options.now ?? (() => Date.now());
	const telemetry =
		options.telemetry ??
		initTelemetryFromEnv(env, { now, serviceName: "dramaticer" });
	const pool =
		options.store === undefined
			? (options.databasePool ?? createPgPoolFromEnv(env))
			: null;
	const controlPlaneStore =
		options.store ??
		(pool === null
			? createInMemoryControlPlaneStore()
			: createPostgresControlPlaneStore(
					createPostgresControlPlaneDatabase(pool),
				));
	const runMigrations = env.DRAMATICER_DB_MIGRATE !== "off";
	let databaseReady: Promise<void> | null = null;
	const initialize = (): Promise<void> => {
		if (options.store !== undefined || pool === null) return Promise.resolve();
		if (databaseReady === null) {
			databaseReady = (async () => {
				const db = createPostgresControlPlaneDatabase(pool);
				if (runMigrations) {
					await applyControlPlaneMigrations(db);
				} else {
					await db.query("SELECT 1");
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
		options.objectStore ?? createObjectStore(objectKind, env, dataDir);
	const stories = new TenantStoryService({ tenants, objects });
	const queue =
		options.queue ??
		new InMemoryJobQueue({
			now,
		});
	const idempotency =
		options.idempotency ??
		(pool === null
			? new InMemoryIdempotencyStore({ now })
			: createPostgresIdempotencyStore(
					createPostgresControlPlaneDatabase(pool),
					{ now },
				));
	const loginLimiter = options.loginLimiter ?? createLoginRateLimiter({ now });
	const version = options.version ?? env.DRAMATICER_VERSION ?? "0.1.0";
	const startedAt = now();

	return {
		dataDir,
		version,
		startedAt,
		maxJsonBodyBytes: options.maxJsonBodyBytes ?? 1_048_576,
		maxAssetBytes: options.maxAssetBytes ?? 25_000_000,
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
			stories.close();
			await telemetry.close();
			queue.close();
			await pool?.end?.();
		},
	};
}

function cryptoRandomSecret(): string {
	return randomBytes(48).toString("base64url");
}
