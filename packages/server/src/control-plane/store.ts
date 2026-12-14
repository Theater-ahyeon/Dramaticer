import { randomUUID } from "node:crypto";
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
	UsageEventRecord,
	UserRecord,
	WebhookDeliveryRecord,
	WebhookEndpointRecord,
	WebhookEndpointSecretRecord,
} from "./types.js";

function now(): string {
	return new Date().toISOString();
}

function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

function normalizeSlug(slug: string): string {
	return slug.trim().toLowerCase();
}

function byCreatedDesc<
	T extends { readonly createdAt: string; readonly id: string },
>(left: T, right: T): number {
	const time = right.createdAt.localeCompare(left.createdAt);
	return time === 0 ? right.id.localeCompare(left.id) : time;
}

function applyCursor<
	T extends { readonly createdAt: string; readonly id: string },
>(
	items: readonly T[],
	before: string | null | undefined,
	beforeId: string | null | undefined,
): readonly T[] {
	if (before === null || before === undefined) return items;
	return items.filter((item) => {
		if (item.createdAt !== before) return item.createdAt < before;
		return beforeId === null || beforeId === undefined
			? false
			: item.id < beforeId;
	});
}

/** 控制面内存实现：用于本地模式、单测与尚未接 Postgres 的灰度环境。 */
export class InMemoryControlPlaneStore implements ControlPlaneStore {
	readonly #users = new Map<string, UserRecord>();
	readonly #userByEmail = new Map<string, string>();
	readonly #orgs = new Map<string, OrgRecord>();
	readonly #orgBySlug = new Map<string, string>();
	readonly #memberships = new Map<string, MembershipRecord>();
	readonly #tenants = new Map<string, TenantRecord>();
	readonly #usage = new Map<string, UsageEventRecord>();
	readonly #usageByIdempotency = new Map<string, string>();
	readonly #audit = new Map<string, AuditEventRecord>();
	readonly #webhooks = new Map<string, WebhookEndpointRecord>();
	readonly #ciphertexts = new Map<string, string>();
	readonly #deliveries = new Map<string, WebhookDeliveryRecord>();

	async createUser(input: CreateUserInput): Promise<UserRecord> {
		const email = normalizeEmail(input.email);
		if (this.#userByEmail.has(email)) {
			throw new Error("邮箱已被注册");
		}
		const timestamp = now();
		const user: UserRecord = {
			id: randomUUID(),
			email,
			passwordHash: input.passwordHash,
			displayName: input.displayName,
			locale: input.locale ?? "zh-CN",
			status: "active",
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		this.#users.set(user.id, user);
		this.#userByEmail.set(email, user.id);
		return user;
	}

	async findUserByEmail(email: string): Promise<UserRecord | null> {
		const id = this.#userByEmail.get(normalizeEmail(email));
		return id === undefined ? null : (this.#users.get(id) ?? null);
	}

	async getUser(id: string): Promise<UserRecord | null> {
		return this.#users.get(id) ?? null;
	}

	async createOrg(input: CreateOrgInput): Promise<OrgRecord> {
		const slug = normalizeSlug(input.slug);
		if (this.#orgBySlug.has(slug)) {
			throw new Error("组织 slug 已被占用");
		}
		const org: OrgRecord = {
			id: randomUUID(),
			slug,
			name: input.name,
			planId: input.planId ?? "free",
			region: input.region ?? "local",
			status: "active",
			createdAt: now(),
		};
		this.#orgs.set(org.id, org);
		this.#orgBySlug.set(slug, org.id);
		return org;
	}

	async getOrg(id: string): Promise<OrgRecord | null> {
		return this.#orgs.get(id) ?? null;
	}

	async getOrgBySlug(slug: string): Promise<OrgRecord | null> {
		const id = this.#orgBySlug.get(normalizeSlug(slug));
		return id === undefined ? null : (this.#orgs.get(id) ?? null);
	}

	async updateOrg(
		id: string,
		input: { readonly name?: string; readonly planId?: string },
	): Promise<OrgRecord | null> {
		const existing = this.#orgs.get(id);
		if (existing === undefined) return null;
		const updated: OrgRecord = {
			...existing,
			name: input.name ?? existing.name,
			planId: input.planId ?? existing.planId,
		};
		this.#orgs.set(id, updated);
		return updated;
	}

	async listOrgsForUser(userId: string): Promise<readonly OrgRecord[]> {
		const orgs: OrgRecord[] = [];
		for (const membership of this.#memberships.values()) {
			if (membership.userId !== userId) continue;
			const org = this.#orgs.get(membership.orgId);
			if (org !== undefined) orgs.push(org);
		}
		return orgs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	}

	async addMembership(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord> {
		if (!this.#orgs.has(orgId)) throw new Error("组织不存在");
		if (!this.#users.has(userId)) throw new Error("用户不存在");
		const key = `${orgId}:${userId}`;
		const existing = this.#memberships.get(key);
		if (existing !== undefined) {
			const updated: MembershipRecord = { ...existing, role };
			this.#memberships.set(key, updated);
			return updated;
		}
		const membership: MembershipRecord = {
			orgId,
			userId,
			role,
			createdAt: now(),
		};
		this.#memberships.set(key, membership);
		return membership;
	}

	async getMembership(
		orgId: string,
		userId: string,
	): Promise<MembershipRecord | null> {
		return this.#memberships.get(`${orgId}:${userId}`) ?? null;
	}

	async updateMembershipRole(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord | null> {
		const key = `${orgId}:${userId}`;
		const existing = this.#memberships.get(key);
		if (existing === undefined) return null;
		const updated: MembershipRecord = { ...existing, role };
		this.#memberships.set(key, updated);
		return updated;
	}

	async removeMembership(orgId: string, userId: string): Promise<boolean> {
		return this.#memberships.delete(`${orgId}:${userId}`);
	}

	async listMemberships(orgId: string): Promise<readonly MembershipRecord[]> {
		return [...this.#memberships.values()]
			.filter((membership) => membership.orgId === orgId)
			.sort((a, b) => {
				const time = b.createdAt.localeCompare(a.createdAt);
				return time === 0 ? b.userId.localeCompare(a.userId) : time;
			});
	}

	async createTenant(input: CreateTenantInput): Promise<TenantRecord> {
		if (!this.#orgs.has(input.orgId)) throw new Error("组织不存在");
		const existing = this.#tenants.get(input.orgId);
		if (existing !== undefined) return existing;
		const timestamp = now();
		const tenant: TenantRecord = {
			orgId: input.orgId,
			region: input.region ?? "local",
			volumeId: input.volumeId ?? `vol-${randomUUID()}`,
			schemaVersion: input.schemaVersion,
			status: "ready",
			leaseOwner: null,
			leaseFencingToken: 0,
			leaseExpiresAt: null,
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		this.#tenants.set(tenant.orgId, tenant);
		return tenant;
	}

	async getTenant(orgId: string): Promise<TenantRecord | null> {
		return this.#tenants.get(orgId) ?? null;
	}

	async acquireTenantWriterLease(
		orgId: string,
		ownerId: string,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		const tenant = this.#tenants.get(orgId);
		if (tenant === undefined) return null;
		const current = now();
		const currentMs = Date.parse(current);
		const expiresMs =
			tenant.leaseExpiresAt === null ? 0 : Date.parse(tenant.leaseExpiresAt);
		const heldByOther =
			tenant.leaseOwner !== null &&
			tenant.leaseOwner !== ownerId &&
			expiresMs > currentMs;
		if (heldByOther) return null;
		const fencingToken =
			tenant.leaseOwner === ownerId
				? tenant.leaseFencingToken
				: tenant.leaseFencingToken + 1;
		const expiresAt = new Date(currentMs + Math.max(1, ttlMs)).toISOString();
		const updated: TenantRecord = {
			...tenant,
			leaseOwner: ownerId,
			leaseFencingToken: fencingToken,
			leaseExpiresAt: expiresAt,
			updatedAt: current,
		};
		this.#tenants.set(orgId, updated);
		return { orgId, ownerId, fencingToken, expiresAt };
	}

	async renewTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
		ttlMs: number,
	): Promise<TenantWriterLease | null> {
		const tenant = this.#tenants.get(orgId);
		if (
			tenant === undefined ||
			tenant.leaseOwner !== ownerId ||
			tenant.leaseFencingToken !== fencingToken
		) {
			return null;
		}
		const current = now();
		const expiresAt = new Date(
			Date.parse(current) + Math.max(1, ttlMs),
		).toISOString();
		this.#tenants.set(orgId, {
			...tenant,
			leaseExpiresAt: expiresAt,
			updatedAt: current,
		});
		return { orgId, ownerId, fencingToken, expiresAt };
	}

	async releaseTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
	): Promise<void> {
		const tenant = this.#tenants.get(orgId);
		if (
			tenant === undefined ||
			tenant.leaseOwner !== ownerId ||
			tenant.leaseFencingToken !== fencingToken
		) {
			return;
		}
		this.#tenants.set(orgId, {
			...tenant,
			leaseOwner: null,
			leaseExpiresAt: null,
			updatedAt: now(),
		});
	}

	async recordUsage(input: RecordUsageInput): Promise<UsageEventRecord> {
		if (!this.#orgs.has(input.orgId)) throw new Error("组织不存在");
		const idempotency =
			input.idempotencyKey === null || input.idempotencyKey === undefined
				? null
				: `${input.orgId}:${input.idempotencyKey}`;
		if (idempotency !== null) {
			const existingId = this.#usageByIdempotency.get(idempotency);
			const existing =
				existingId === undefined ? undefined : this.#usage.get(existingId);
			if (existing !== undefined) return existing;
		}
		const event: UsageEventRecord = {
			id: randomUUID(),
			orgId: input.orgId,
			storyId: input.storyId ?? null,
			runId: input.runId ?? null,
			role: input.role,
			provider: input.provider,
			model: input.model,
			inputTokens: input.inputTokens,
			outputTokens: input.outputTokens,
			cachedTokens: input.cachedTokens ?? 0,
			costMicros: input.costMicros,
			currency: input.currency ?? "USD",
			idempotencyKey: input.idempotencyKey ?? null,
			createdAt: now(),
		};
		this.#usage.set(event.id, event);
		if (idempotency !== null) {
			this.#usageByIdempotency.set(idempotency, event.id);
		}
		return event;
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
		const filtered = applyCursor(
			[...this.#usage.values()]
				.filter((event) => event.orgId === orgId)
				.sort(byCreatedDesc),
			options.before,
			options.beforeId,
		);
		return filtered.slice(0, limit);
	}

	async appendAudit(input: AppendAuditInput): Promise<AuditEventRecord> {
		const event: AuditEventRecord = {
			id: randomUUID(),
			orgId: input.orgId ?? null,
			actorUserId: input.actorUserId ?? null,
			actorType: input.actorType,
			action: input.action,
			targetType: input.targetType ?? null,
			targetId: input.targetId ?? null,
			requestId: input.requestId ?? null,
			ip: input.ip ?? null,
			userAgent: input.userAgent ?? null,
			metadata: input.metadata ?? {},
			createdAt: now(),
		};
		this.#audit.set(event.id, event);
		return event;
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
		const filtered = applyCursor(
			[...this.#audit.values()]
				.filter((event) => event.orgId === orgId)
				.sort(byCreatedDesc),
			options.before,
			options.beforeId,
		);
		return filtered.slice(0, limit);
	}

	async createWebhookEndpoint(
		input: CreateWebhookEndpointInput,
	): Promise<WebhookEndpointRecord> {
		if (!this.#orgs.has(input.orgId)) throw new Error("组织不存在");
		const timestamp = now();
		const endpoint: WebhookEndpointRecord = {
			id: input.id ?? randomUUID(),
			orgId: input.orgId,
			url: input.url,
			secretKeyId: input.secretKeyId,
			secretLast4: input.secretLast4 ?? null,
			enabled: true,
			createdAt: timestamp,
			updatedAt: timestamp,
			disabledAt: null,
		};
		this.#webhooks.set(endpoint.id, endpoint);
		this.#ciphertexts.set(endpoint.id, input.secretCiphertext);
		return endpoint;
	}

	async listWebhookEndpoints(
		orgId: string,
		options: { readonly includeDisabled?: boolean } = {},
	): Promise<readonly WebhookEndpointRecord[]> {
		return [...this.#webhooks.values()]
			.filter(
				(endpoint) =>
					endpoint.orgId === orgId &&
					(options.includeDisabled === true || endpoint.enabled),
			)
			.sort(byCreatedDesc);
	}

	async getWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const endpoint = this.#webhooks.get(id);
		return endpoint !== undefined && endpoint.orgId === orgId ? endpoint : null;
	}

	async listWebhookEndpointSecrets(
		orgId: string,
	): Promise<readonly WebhookEndpointSecretRecord[]> {
		return [...this.#webhooks.values()]
			.filter((endpoint) => endpoint.orgId === orgId && endpoint.enabled)
			.sort(byCreatedDesc)
			.map((endpoint) => ({
				id: endpoint.id,
				orgId: endpoint.orgId,
				url: endpoint.url,
				secretCiphertext: this.#ciphertexts.get(endpoint.id) ?? "",
				secretKeyId: endpoint.secretKeyId,
			}))
			.filter((record) => record.secretCiphertext.length > 0);
	}

	async disableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const existing = await this.getWebhookEndpoint(orgId, id);
		if (existing === null || !existing.enabled) return null;
		const timestamp = now();
		const updated: WebhookEndpointRecord = {
			...existing,
			enabled: false,
			updatedAt: timestamp,
			disabledAt: timestamp,
		};
		this.#webhooks.set(id, updated);
		return updated;
	}

	async enableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null> {
		const existing = await this.getWebhookEndpoint(orgId, id);
		if (existing === null) return null;
		if (existing.enabled) return existing;
		const timestamp = now();
		const updated: WebhookEndpointRecord = {
			...existing,
			enabled: true,
			updatedAt: timestamp,
			disabledAt: null,
		};
		this.#webhooks.set(id, updated);
		return updated;
	}

	async recordWebhookDelivery(
		input: RecordWebhookDeliveryInput,
	): Promise<WebhookDeliveryRecord> {
		const key = `${input.endpointId}:${input.eventId}`;
		const existing = this.#deliveries.get(key);
		const timestamp = now();
		const record: WebhookDeliveryRecord =
			existing === undefined
				? {
						id: randomUUID(),
						orgId: input.orgId,
						endpointId: input.endpointId,
						eventId: input.eventId,
						kind: input.kind,
						status: input.status,
						attempts: 1,
						lastStatusCode: input.lastStatusCode ?? null,
						lastError: input.lastError ?? null,
						createdAt: timestamp,
						updatedAt: timestamp,
					}
				: {
						...existing,
						status: input.status,
						attempts: existing.attempts + 1,
						lastStatusCode: input.lastStatusCode ?? null,
						lastError: input.lastError ?? null,
						updatedAt: timestamp,
					};
		this.#deliveries.set(key, record);
		return record;
	}

	async getWebhookDelivery(
		orgId: string,
		endpointId: string,
		deliveryId: string,
	): Promise<WebhookDeliveryRecord | null> {
		const record = [...this.#deliveries.values()].find(
			(item) =>
				item.id === deliveryId &&
				item.orgId === orgId &&
				item.endpointId === endpointId,
		);
		return record ?? null;
	}

	async countConsecutiveWebhookFailures(
		orgId: string,
		endpointId: string,
		limit = 200,
	): Promise<number> {
		const bounded = Math.max(1, Math.min(limit, 1_000));
		const rows = [...this.#deliveries.values()]
			.filter(
				(record) => record.orgId === orgId && record.endpointId === endpointId,
			)
			.sort((left, right) => {
				const time = right.updatedAt.localeCompare(left.updatedAt);
				return time === 0 ? right.id.localeCompare(left.id) : time;
			})
			.slice(0, bounded);
		let count = 0;
		for (const row of rows) {
			if (row.status !== "failed") break;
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
		return [...this.#deliveries.values()]
			.filter(
				(record) => record.orgId === orgId && record.endpointId === endpointId,
			)
			.sort(byCreatedDesc)
			.slice(0, limit);
	}
}

export function createInMemoryControlPlaneStore(): InMemoryControlPlaneStore {
	return new InMemoryControlPlaneStore();
}
