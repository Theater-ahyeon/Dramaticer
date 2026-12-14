import { join, resolve } from "node:path";
import { ControlPlaneError } from "./auth.js";
import type { ControlPlaneStore, OrgRecord, TenantRecord } from "./types.js";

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
}
