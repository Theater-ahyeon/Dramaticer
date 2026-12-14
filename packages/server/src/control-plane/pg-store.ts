import { randomUUID } from "node:crypto";
import type { ControlPlaneDatabase } from "./migrations.js";
import type {
	AppendAuditInput,
	AuditEventRecord,
	ControlPlaneRole,
	ControlPlaneStore,
	CreateOrgInput,
	CreateTenantInput,
	CreateUserInput,
	CreateWebhookEndpointInput,
	MembershipRecord,
	OrgRecord,
	RecordUsageInput,
	RecordWebhookDeliveryInput,
	TenantRecord,
	TenantWriterLease,
	UpdateOrgInput,
	UsageEventRecord,
	UserRecord,
	WebhookDeliveryRecord,
	WebhookEndpointRecord,
	WebhookEndpointSecretRecord,
} from "./types.js";

type Row = Readonly<Record<string, unknown>>;

const UNIQUE_VIOLATION = /duplicate key value violates unique constraint/;

function rowOf(rows: readonly unknown[] | undefined): Row | null {
	const first = rows?.[0];
	if (first === undefined || first === null) return null;
	return first as Row;
}

function text(value: unknown, label: string): string {
	if (typeof value !== "string") {
		throw new Error(`控制面字段 ${label} 不是字符串`);
	}
	return value;
}

function nullableText(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" ? value : String(value);
}

function integer(value: unknown, label: string): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "bigint") return Number(value);
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	throw new Error(`控制面字段 ${label} 不是数字`);
}

/** pg 对 timestamptz 可能返回 Date，pg-mem 返回字符串；统一成 ISO-8601。 */
function timestamp(value: unknown, label: string): string {
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "string") {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
	}
	throw new Error(`控制面字段 ${label} 不是时间`);
}

function mapUser(row: Row): UserRecord {
	return {
		id: text(row.id, "users.id"),
		email: text(row.email, "users.email"),
		passwordHash: nullableText(row.password_hash),
		displayName: text(row.display_name, "users.display_name"),
		locale: text(row.locale, "users.locale"),
		status: text(row.status, "users.status") as UserRecord["status"],
		createdAt: timestamp(row.created_at, "users.created_at"),
		updatedAt: timestamp(row.updated_at, "users.updated_at"),
	};
}

function mapOrg(row: Row): OrgRecord {
	return {
		id: text(row.id, "orgs.id"),
		slug: text(row.slug, "orgs.slug"),
		name: text(row.name, "orgs.name"),
		planId: text(row.plan_id, "orgs.plan_id"),
		region: text(row.region, "orgs.region"),
		status: text(row.status, "orgs.status") as OrgRecord["status"],
		createdAt: timestamp(row.created_at, "orgs.created_at"),
	};
}

function mapMembership(row: Row): MembershipRecord {
	return {
		orgId: text(row.org_id, "memberships.org_id"),
		userId: text(row.user_id, "memberships.user_id"),
		role: text(row.role, "memberships.role") as ControlPlaneRole,
		createdAt: timestamp(row.created_at, "memberships.created_at"),
	};
}

function mapTenant(row: Row): TenantRecord {
	return {
		orgId: text(row.org_id, "tenant_databases.org_id"),
		region: text(row.region, "tenant_databases.region"),
		volumeId: text(row.volume_id, "tenant_databases.volume_id"),
		schemaVersion: integer(
			row.schema_version,
			"tenant_databases.schema_version",
		),
		status: text(
			row.status,
			"tenant_databases.status",
		) as TenantRecord["status"],
		leaseOwner: nullableText(row.lease_owner),
		leaseFencingToken: integer(
			row.lease_fencing_token,
			"tenant_databases.lease_fencing_token",
		),
		leaseExpiresAt:
			row.lease_expires_at === null || row.lease_expires_at === undefined
				? null
				: timestamp(row.lease_expires_at, "tenant_databases.lease_expires_at"),
		createdAt: timestamp(row.created_at, "tenant_databases.created_at"),
		updatedAt: timestamp(row.updated_at, "tenant_databases.updated_at"),
	};
}

function mapTenantLease(row: Row): TenantWriterLease {
	return {
		orgId: text(row.org_id, "tenant_databases.org_id"),
		ownerId: text(row.lease_owner, "tenant_databases.lease_owner"),
		fencingToken: integer(
			row.lease_fencing_token,
			"tenant_databases.lease_fencing_token",
		),
		expiresAt: timestamp(
			row.lease_expires_at,
			"tenant_databases.lease_expires_at",
		),
	};
}

function mapUsage(row: Row): UsageEventRecord {
	return {
		id: text(row.id, "usage_events.id"),
		orgId: text(row.org_id, "usage_events.org_id"),
		storyId: nullableText(row.story_id),
		runId: nullableText(row.run_id),
		role: text(row.role, "usage_events.role"),
		provider: text(row.provider, "usage_events.provider"),
		model: text(row.model, "usage_events.model"),
		inputTokens: integer(row.input_tokens, "usage_events.input_tokens"),
		outputTokens: integer(row.output_tokens, "usage_events.output_tokens"),
		cachedTokens: integer(row.cached_tokens, "usage_events.cached_tokens"),
		costMicros: integer(row.cost_micros, "usage_events.cost_micros"),
		currency: text(row.currency, "usage_events.currency"),
		idempotencyKey: nullableText(row.idempotency_key),
		createdAt: timestamp(row.created_at, "usage_events.created_at"),
	};
}

function parseMetadata(value: unknown): Readonly<Record<string, unknown>> {
	if (value === null || value === undefined) return {};
	if (typeof value === "string") {
		try {
			const parsed: unknown = JSON.parse(value);
			return typeof parsed === "object" && parsed !== null
				? (parsed as Record<string, unknown>)
				: {};
		} catch {
			return {};
		}
	}
	if (typeof value === "object") return value as Record<string, unknown>;
	return {};
}

function mapAudit(row: Row): AuditEventRecord {
	return {
		id: text(row.id, "audit_events.id"),
		orgId: nullableText(row.org_id),
		actorUserId: nullableText(row.actor_user_id),
		actorType: text(
			row.actor_type,
			"audit_events.actor_type",
		) as AuditEventRecord["actorType"],
		action: text(row.action, "audit_events.action"),
		targetType: nullableText(row.target_type),
		targetId: nullableText(row.target_id),
		requestId: nullableText(row.request_id),
		ip: nullableText(row.ip),
		userAgent: nullableText(row.user_agent),
		metadata: parseMetadata(row.metadata),
		createdAt: timestamp(row.created_at, "audit_events.created_at"),
	};
}

function mapWebhookEndpoint(row: Row): WebhookEndpointRecord {
	return {
		id: text(row.id, "webhook_endpoints.id"),
		orgId: text(row.org_id, "webhook_endpoints.org_id"),
		url: text(row.url, "webhook_endpoints.url"),
		secretKeyId: text(row.secret_key_id, "webhook_endpoints.secret_key_id"),
		secretLast4: nullableText(row.secret_last4),
		enabled: row.enabled === true || row.enabled === "true",
		createdAt: timestamp(row.created_at, "webhook_endpoints.created_at"),
		updatedAt: timestamp(row.updated_at, "webhook_endpoints.updated_at"),
		disabledAt:
			row.disabled_at === null || row.disabled_at === undefined
				? null
				: timestamp(row.disabled_at, "webhook_endpoints.disabled_at"),
	};
}

function mapWebhookDelivery(row: Row): WebhookDeliveryRecord {
	return {
		id: text(row.id, "webhook_deliveries.id"),
		orgId: text(row.org_id, "webhook_deliveries.org_id"),
		endpointId: text(row.endpoint_id, "webhook_deliveries.endpoint_id"),
		eventId: text(row.event_id, "webhook_deliveries.event_id"),
		kind: text(row.kind, "webhook_deliveries.kind"),
		status: text(
			row.status,
			"webhook_deliveries.status",
		) as WebhookDeliveryRecord["status"],
		attempts: integer(row.attempts, "webhook_deliveries.attempts"),
		lastStatusCode:
			row.last_status_code === null || row.last_status_code === undefined
				? null
				: integer(row.last_status_code, "webhook_deliveries.last_status_code"),
		lastError: nullableText(row.last_error),
		createdAt: timestamp(row.created_at, "webhook_deliveries.created_at"),
		updatedAt: timestamp(row.updated_at, "webhook_deliveries.updated_at"),
	};
}

function isUniqueViolation(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return UNIQUE_VIOLATION.test(message);
}

/** 控制面 Postgres 实现；所有值走 $n 参数，只有固定列名拼进 SQL。 */
export class PostgresControlPlaneStore implements ControlPlaneStore {
	readonly #db: ControlPlaneDatabase;

	constructor(db: ControlPlaneDatabase) {
		this.#db = db;
	}

	async createUser(input: CreateUserInput): Promise<UserRecord> {
		const email = input.email.trim().toLowerCase();
		try {
			const row = rowOf(
				await this.#db.query(
					`INSERT INTO users (id, email, password_hash, display_name, locale)
					 VALUES ($1, $2, $3, $4, $5)
					 RETURNING *`,
					[
						randomUUID(),
						email,
						input.passwordHash,
						input.displayName,
						input.locale ?? "zh-CN",
					],
				),
			);
			if (row === null) throw new Error("用户写入失败");
			return mapUser(row);
		} catch (error) {
			if (isUniqueViolation(error)) throw new Error("邮箱已被注册");
			throw error;
		}
	}

	async findUserByEmail(email: string): Promise<UserRecord | null> {
		const row = rowOf(
			await this.#db.query(
				"SELECT * FROM users WHERE lower(email) = lower($1) LIMIT 1",
				[email.trim()],
			),
		);
		return row === null ? null : mapUser(row);
	}

	async getUser(id: string): Promise<UserRecord | null> {
		const row = rowOf(
			await this.#db.query("SELECT * FROM users WHERE id = $1 LIMIT 1", [id]),
		);
		return row === null ? null : mapUser(row);
	}

	async createOrg(input: CreateOrgInput): Promise<OrgRecord> {
		const slug = input.slug.trim().toLowerCase();
		try {
			const row = rowOf(
				await this.#db.query(
					`INSERT INTO orgs (id, slug, name, plan_id, region)
					 VALUES ($1, $2, $3, $4, $5)
					 RETURNING *`,
					[
						randomUUID(),
						slug,
						input.name,
						input.planId ?? "free",
						input.region ?? "local",
					],
				),
			);
			if (row === null) throw new Error("组织写入失败");
			return mapOrg(row);
		} catch (error) {
			if (isUniqueViolation(error)) throw new Error("组织 slug 已被占用");
			throw error;
		}
	}

	async getOrg(id: string): Promise<OrgRecord | null> {
		const row = rowOf(
			await this.#db.query("SELECT * FROM orgs WHERE id = $1 LIMIT 1", [id]),
		);
		return row === null ? null : mapOrg(row);
	}

	async getOrgBySlug(slug: string): Promise<OrgRecord | null> {
		const row = rowOf(
			await this.#db.query(
				"SELECT * FROM orgs WHERE lower(slug) = lower($1) LIMIT 1",
				[slug.trim()],
			),
		);
		return row === null ? null : mapOrg(row);
	}

	async updateOrg(
		id: string,
		input: UpdateOrgInput,
	): Promise<OrgRecord | null> {
		const params: unknown[] = [];
		const assignments: string[] = [];
		if (input.name !== undefined) {
			params.push(input.name);
			assignments.push(`name = $${params.length}`);
		}
		if (input.planId !== undefined) {
			params.push(input.planId);
			assignments.push(`plan_id = $${params.length}`);
		}
		if (assignments.length === 0) return await this.getOrg(id);
		params.push(id);
		const row = rowOf(
			await this.#db.query(
				`UPDATE orgs SET ${assignments.join(", ")}
				 WHERE id = $${params.length}
				 RETURNING *`,
				params,
			),
		);
		return row === null ? null : mapOrg(row);
	}

	async listOrgsForUser(userId: string): Promise<readonly OrgRecord[]> {
		const rows = await this.#db.query(
			`SELECT o.* FROM orgs o
			 JOIN memberships m ON m.org_id = o.id
			 WHERE m.user_id = $1
			 ORDER BY o.created_at ASC, o.id ASC`,
			[userId],
		);
		return rows.map((row) => mapOrg(row as Row));
	}

	async addMembership(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord> {
		const existing = await this.getMembership(orgId, userId);
		if (existing === null) {
			const org = await this.getOrg(orgId);
			if (org === null) throw new Error("组织不存在");
			const user = await this.getUser(userId);
			if (user === null) throw new Error("用户不存在");
		}
		const row = rowOf(
			await this.#db.query(
				`INSERT INTO memberships (org_id, user_id, role)
				 VALUES ($1, $2, $3)
				 ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role
				 RETURNING *`,
				[orgId, userId, role],
			),
		);
		if (row === null) throw new Error("成员写入失败");
		return mapMembership(row);
	}

	async getMembership(
		orgId: string,
		userId: string,
	): Promise<MembershipRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`SELECT * FROM memberships
				 WHERE org_id = $1 AND user_id = $2
				 LIMIT 1`,
				[orgId, userId],
			),
		);
		return row === null ? null : mapMembership(row);
	}

	async updateMembershipRole(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`UPDATE memberships SET role = $3
				 WHERE org_id = $1 AND user_id = $2
				 RETURNING *`,
				[orgId, userId, role],
			),
		);
		return row === null ? null : mapMembership(row);
	}

	async removeMembership(orgId: string, userId: string): Promise<boolean> {
		const rows = await this.#db.query(
			`DELETE FROM memberships
			 WHERE org_id = $1 AND user_id = $2
			 RETURNING user_id`,
			[orgId, userId],
		);
		return rows.length > 0;
	}

	async listMemberships(orgId: string): Promise<readonly MembershipRecord[]> {
		const rows = await this.#db.query(
			`SELECT * FROM memberships
			 WHERE org_id = $1
			 ORDER BY created_at DESC, user_id DESC`,
			[orgId],
		);
		return rows.map((row) => mapMembership(row as Row));
	}

	async createTenant(input: CreateTenantInput): Promise<TenantRecord> {
		const existing = await this.getTenant(input.orgId);
		if (existing !== null) return existing;
		const row = rowOf(
			await this.#db.query(
				`INSERT INTO tenant_databases
					(org_id, region, volume_id, schema_version, status)
				 VALUES ($1, $2, $3, $4, 'ready')
				 RETURNING *`,
				[
					input.orgId,
					input.region ?? "local",
					input.volumeId ?? `vol-${randomUUID()}`,
					input.schemaVersion,
				],
			),
		);
		if (row === null) throw new Error("租户库写入失败");
		return mapTenant(row);
	}

	async getTenant(orgId: string): Promise<TenantRecord | null> {
		const row = rowOf(
			await this.#db.query(
				"SELECT * FROM tenant_databases WHERE org_id = $1 LIMIT 1",
				[orgId],
			),
		);
		return row === null ? null : mapTenant(row);
	}

	async acquireTenantWriterLease(
		orgId: string,
		ownerId: string,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		const row = rowOf(
			await this.#db.query(
				`UPDATE tenant_databases
				 SET lease_owner = $2,
				     lease_fencing_token = CASE
				       WHEN lease_owner = $2 THEN lease_fencing_token
				       ELSE lease_fencing_token + 1
				     END,
				     lease_expires_at = now() + ($3::text)::interval,
				     updated_at = now()
				 WHERE org_id = $1
				   AND (lease_owner IS NULL
				        OR lease_owner = $2
				        OR lease_expires_at IS NULL
				        OR lease_expires_at <= now())
				 RETURNING *`,
				[orgId, ownerId, `${Math.max(1, ttlMs)} milliseconds`],
			),
		);
		return row === null ? null : mapTenantLease(row);
	}

	async renewTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		const row = rowOf(
			await this.#db.query(
				`UPDATE tenant_databases
				 SET lease_expires_at = now() + ($4::text)::interval,
				     updated_at = now()
				 WHERE org_id = $1 AND lease_owner = $2 AND lease_fencing_token = $3
				 RETURNING *`,
				[orgId, ownerId, fencingToken, `${Math.max(1, ttlMs)} milliseconds`],
			),
		);
		return row === null ? null : mapTenantLease(row);
	}

	async releaseTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
	): Promise<void> {
		await this.#db.query(
			`UPDATE tenant_databases
			 SET lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
			 WHERE org_id = $1 AND lease_owner = $2 AND lease_fencing_token = $3`,
			[orgId, ownerId, fencingToken],
		);
	}

	async recordUsage(input: RecordUsageInput): Promise<UsageEventRecord> {
		const key = input.idempotencyKey ?? null;
		if (key !== null) {
			const existing = await this.#findUsageByKey(input.orgId, key);
			if (existing !== null) return existing;
		}
		try {
			const row = rowOf(
				await this.#db.query(
					`INSERT INTO usage_events
						(id, org_id, story_id, run_id, role, provider, model,
						 input_tokens, output_tokens, cached_tokens, cost_micros,
						 currency, idempotency_key)
					 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
					 RETURNING *`,
					[
						randomUUID(),
						input.orgId,
						input.storyId ?? null,
						input.runId ?? null,
						input.role,
						input.provider,
						input.model,
						input.inputTokens,
						input.outputTokens,
						input.cachedTokens ?? 0,
						input.costMicros,
						input.currency ?? "USD",
						key,
					],
				),
			);
			if (row === null) throw new Error("用量写入失败");
			return mapUsage(row);
		} catch (error) {
			// 并发下同一幂等键可能已被另一个请求写入；返回已存在的那条。
			if (key !== null && isUniqueViolation(error)) {
				const existing = await this.#findUsageByKey(input.orgId, key);
				if (existing !== null) return existing;
			}
			throw error;
		}
	}

	async listUsage(
		orgId: string,
		options: {
			readonly limit?: number;
			readonly before?: string | null;
			readonly beforeId?: string | null;
		} = {},
	): Promise<readonly UsageEventRecord[]> {
		const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
		const params: unknown[] = [orgId];
		let where = "org_id = $1";
		if (options.before !== null && options.before !== undefined) {
			params.push(options.before);
			const timeParam = params.length;
			params.push(options.beforeId ?? "");
			where += ` AND (created_at < $${timeParam} OR (created_at = $${timeParam} AND id < $${params.length}))`;
		}
		params.push(limit);
		const rows = await this.#db.query(
			`SELECT * FROM usage_events
			 WHERE ${where}
			 ORDER BY created_at DESC, id DESC
			 LIMIT $${params.length}`,
			params,
		);
		return rows.map((row) => mapUsage(row as Row));
	}

	async appendAudit(input: AppendAuditInput): Promise<AuditEventRecord> {
		const row = rowOf(
			await this.#db.query(
				`INSERT INTO audit_events
					(id, org_id, actor_user_id, actor_type, action, target_type,
					 target_id, request_id, ip, user_agent, metadata)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
				 RETURNING *`,
				[
					randomUUID(),
					input.orgId ?? null,
					input.actorUserId ?? null,
					input.actorType,
					input.action,
					input.targetType ?? null,
					input.targetId ?? null,
					input.requestId ?? null,
					input.ip ?? null,
					input.userAgent ?? null,
					JSON.stringify(input.metadata ?? {}),
				],
			),
		);
		if (row === null) throw new Error("审计写入失败");
		return mapAudit(row);
	}

	async listAudit(
		orgId: string,
		options: {
			readonly limit?: number;
			readonly before?: string | null;
			readonly beforeId?: string | null;
		} = {},
	): Promise<readonly AuditEventRecord[]> {
		const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
		const params: unknown[] = [orgId];
		let where = "org_id = $1";
		if (options.before !== null && options.before !== undefined) {
			params.push(options.before);
			const timeParam = params.length;
			params.push(options.beforeId ?? "");
			where += ` AND (created_at < $${timeParam} OR (created_at = $${timeParam} AND id < $${params.length}))`;
		}
		params.push(limit);
		const rows = await this.#db.query(
			`SELECT * FROM audit_events
			 WHERE ${where}
			 ORDER BY created_at DESC, id DESC
			 LIMIT $${params.length}`,
			params,
		);
		return rows.map((row) => mapAudit(row as Row));
	}

	async createWebhookEndpoint(
		input: CreateWebhookEndpointInput,
	): Promise<WebhookEndpointRecord> {
		const row = rowOf(
			await this.#db.query(
				`INSERT INTO webhook_endpoints
					(id, org_id, url, secret_ciphertext, secret_key_id, secret_last4)
				 VALUES ($1, $2, $3, $4, $5, $6)
				 RETURNING *`,
				[
					input.id ?? randomUUID(),
					input.orgId,
					input.url,
					input.secretCiphertext,
					input.secretKeyId,
					input.secretLast4 ?? null,
				],
			),
		);
		if (row === null) throw new Error("webhook 订阅写入失败");
		return mapWebhookEndpoint(row);
	}

	async listWebhookEndpoints(
		orgId: string,
		options: { readonly includeDisabled?: boolean } = {},
	): Promise<readonly WebhookEndpointRecord[]> {
		const rows = await this.#db.query(
			`SELECT * FROM webhook_endpoints
			 WHERE org_id = $1${options.includeDisabled === true ? "" : " AND enabled"}
			 ORDER BY created_at DESC, id DESC`,
			[orgId],
		);
		return rows.map((row) => mapWebhookEndpoint(row as Row));
	}

	async getWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const row = rowOf(
			await this.#db.query(
				"SELECT * FROM webhook_endpoints WHERE org_id = $1 AND id = $2 LIMIT 1",
				[orgId, id],
			),
		);
		return row === null ? null : mapWebhookEndpoint(row);
	}

	async listWebhookEndpointSecrets(
		orgId: string,
	): Promise<readonly WebhookEndpointSecretRecord[]> {
		const rows = await this.#db.query(
			`SELECT id, org_id, url, secret_ciphertext, secret_key_id
			 FROM webhook_endpoints
			 WHERE org_id = $1 AND enabled
			 ORDER BY created_at DESC, id DESC`,
			[orgId],
		);
		return rows.map((row) => {
			const record = row as Row;
			return {
				id: text(record.id, "webhook_endpoints.id"),
				orgId: text(record.org_id, "webhook_endpoints.org_id"),
				url: text(record.url, "webhook_endpoints.url"),
				secretCiphertext: text(
					record.secret_ciphertext,
					"webhook_endpoints.secret_ciphertext",
				),
				secretKeyId: text(
					record.secret_key_id,
					"webhook_endpoints.secret_key_id",
				),
			};
		});
	}

	async disableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`UPDATE webhook_endpoints
				 SET enabled = false, disabled_at = now(), updated_at = now()
				 WHERE org_id = $1 AND id = $2 AND enabled
				 RETURNING *`,
				[orgId, id],
			),
		);
		return row === null ? null : mapWebhookEndpoint(row);
	}

	async enableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`UPDATE webhook_endpoints
				 SET enabled = true, disabled_at = NULL, updated_at = now()
				 WHERE org_id = $1 AND id = $2
				 RETURNING *`,
				[orgId, id],
			),
		);
		return row === null ? null : mapWebhookEndpoint(row);
	}

	async recordWebhookDelivery(
		input: RecordWebhookDeliveryInput,
	): Promise<WebhookDeliveryRecord> {
		return await this.#db.transaction(async (tx) => {
			const existing = rowOf(
				await tx.query(
					`SELECT * FROM webhook_deliveries
					 WHERE endpoint_id = $1 AND event_id = $2
					 LIMIT 1`,
					[input.endpointId, input.eventId],
				),
			);
			const row =
				existing === null
					? rowOf(
							await tx.query(
								`INSERT INTO webhook_deliveries
									(id, org_id, endpoint_id, event_id, kind, status,
									 attempts, last_status_code, last_error)
								 VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
								 RETURNING *`,
								[
									randomUUID(),
									input.orgId,
									input.endpointId,
									input.eventId,
									input.kind,
									input.status,
									input.lastStatusCode ?? null,
									input.lastError ?? null,
								],
							),
						)
					: rowOf(
							await tx.query(
								`UPDATE webhook_deliveries
								 SET status = $1, attempts = attempts + 1,
								     last_status_code = $2, last_error = $3, updated_at = now()
								 WHERE id = $4
								 RETURNING *`,
								[
									input.status,
									input.lastStatusCode ?? null,
									input.lastError ?? null,
									text(existing.id, "webhook_deliveries.id"),
								],
							),
						);
			if (row === null) throw new Error("webhook 投递记录写入失败");
			return mapWebhookDelivery(row);
		});
	}

	async getWebhookDelivery(
		orgId: string,
		endpointId: string,
		deliveryId: string,
	): Promise<WebhookDeliveryRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`SELECT * FROM webhook_deliveries
				 WHERE org_id = $1 AND endpoint_id = $2 AND id = $3
				 LIMIT 1`,
				[orgId, endpointId, deliveryId],
			),
		);
		return row === null ? null : mapWebhookDelivery(row);
	}

	async countConsecutiveWebhookFailures(
		orgId: string,
		endpointId: string,
		limit = 200,
	): Promise<number> {
		const bounded = Math.max(1, Math.min(limit, 1_000));
		const rows = await this.#db.query(
			`SELECT status FROM webhook_deliveries
			 WHERE org_id = $1 AND endpoint_id = $2
			 ORDER BY updated_at DESC, id DESC
			 LIMIT $3`,
			[orgId, endpointId, bounded],
		);
		let count = 0;
		for (const row of rows) {
			if (text((row as Row).status, "webhook_deliveries.status") !== "failed") {
				break;
			}
			count += 1;
		}
		return count;
	}

	async listWebhookDeliveries(
		orgId: string,
		endpointId: string,
		options: { readonly limit?: number } = {},
	): Promise<readonly WebhookDeliveryRecord[]> {
		const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
		const rows = await this.#db.query(
			`SELECT * FROM webhook_deliveries
			 WHERE org_id = $1 AND endpoint_id = $2
			 ORDER BY created_at DESC, id DESC
			 LIMIT $3`,
			[orgId, endpointId, limit],
		);
		return rows.map((row) => mapWebhookDelivery(row as Row));
	}

	async #findUsageByKey(
		orgId: string,
		key: string,
	): Promise<UsageEventRecord | null> {
		const row = rowOf(
			await this.#db.query(
				`SELECT * FROM usage_events
				 WHERE org_id = $1 AND idempotency_key = $2
				 LIMIT 1`,
				[orgId, key],
			),
		);
		return row === null ? null : mapUsage(row);
	}
}

export function createPostgresControlPlaneStore(
	db: ControlPlaneDatabase,
): PostgresControlPlaneStore {
	return new PostgresControlPlaneStore(db);
}
