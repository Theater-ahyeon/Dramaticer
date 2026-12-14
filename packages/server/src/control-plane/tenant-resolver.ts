import { join, resolve } from "node:path";
import { ControlPlaneError } from "./auth.js";
import type {
	ControlPlaneStore,
	OrgRecord,
	TenantRecord,
	TenantWriterLease,
} from "./types.js";

export interface TenantBinding {
	readonly org: OrgRecord;
	readonly tenant: TenantRecord;
	readonly databasePath: string;
}

export interface TenantResolverOptions {
	readonly store: ControlPlaneStore;
	readonly dataDir: string;
}

function assertSafeSegment(value: string): string {
	if (!/^[A-Za-z0-9._-]+$/.test(value)) {
		throw new ControlPlaneError(400, "bad_request", "租户标识不合法");
	}
	return value;
}

/**
 * 租户解析：只接受控制面已注册且状态为 ready 的组织。
 * 数据库路径固定为 `<dataDir>/tenants/<orgId>/story.sqlite`，禁止路径穿越。
 */
export class ControlPlaneTenantResolver {
	readonly #store: ControlPlaneStore;
	readonly #dataDir: string;

	constructor(options: TenantResolverOptions) {
		this.#store = options.store;
		this.#dataDir = resolve(options.dataDir);
	}

	async resolve(orgId: string): Promise<TenantBinding> {
		const safeOrgId = assertSafeSegment(orgId);
		const org = await this.#store.getOrg(safeOrgId);
		if (org === null) {
			throw new ControlPlaneError(404, "not_found", "组织不存在");
		}
		if (org.status === "suspended" || org.status === "deleted") {
			throw new ControlPlaneError(403, "forbidden", "组织不可用");
		}
		const tenant = await this.#store.getTenant(safeOrgId);
		if (tenant === null) {
			throw new ControlPlaneError(
				503,
				"tenant_unavailable",
				"租户数据库尚未注册",
			);
		}
		if (tenant.status !== "ready") {
			throw new ControlPlaneError(
				503,
				"tenant_unavailable",
				`租户数据库当前状态为 ${tenant.status}`,
			);
		}
		return {
			org,
			tenant,
			databasePath: join(this.#dataDir, "tenants", safeOrgId, "story.sqlite"),
		};
	}

	/**
	 * 申请租户库单写者租约。多实例共享同一租户 SQLite 时，只有拿到租约的
	 * 实例可以打开数据库；其余实例收到明确拒绝而不是静默双写。
	 */
	async acquireWriter(
		orgId: string,
		ownerId: string,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		const safeOrgId = assertSafeSegment(orgId);
		return this.#store.acquireTenantWriterLease(safeOrgId, ownerId, ttlMs);
	}

	async renewWriter(
		orgId: string,
		ownerId: string,
		fencingToken: number,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		return this.#store.renewTenantWriterLease(
			orgId,
			ownerId,
			fencingToken,
			ttlMs,
		);
	}

	async releaseWriter(
		orgId: string,
		ownerId: string,
		fencingToken: number,
	): Promise<void> {
		await this.#store.releaseTenantWriterLease(orgId, ownerId, fencingToken);
	}
}
