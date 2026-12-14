/** 控制面角色；与 protocol 的 V1RoleSchema 保持一致。 */
export const CONTROL_PLANE_ROLES = [
	"owner",
	"admin",
	"editor",
	"viewer",
	"billing",
] as const;

export type ControlPlaneRole = (typeof CONTROL_PLANE_ROLES)[number];

export type UserStatus = "active" | "suspended" | "deleted";
export type OrgStatus = "active" | "past_due" | "suspended" | "deleted";
export type TenantStatus = "provisioning" | "ready" | "migrating" | "disabled";

export interface UserRecord {
	readonly id: string;
	readonly email: string;
	readonly passwordHash: string | null;
	readonly displayName: string;
	readonly locale: string;
	readonly status: UserStatus;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface OrgRecord {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly planId: string;
	readonly region: string;
	readonly status: OrgStatus;
	readonly createdAt: string;
}

export interface MembershipRecord {
	readonly orgId: string;
	readonly userId: string;
	readonly role: ControlPlaneRole;
	readonly createdAt: string;
}

export interface TenantRecord {
	readonly orgId: string;
	readonly region: string;
	readonly volumeId: string;
	readonly schemaVersion: number;
	readonly status: TenantStatus;
	readonly leaseOwner: string | null;
	readonly leaseFencingToken: number;
	readonly leaseExpiresAt: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface TenantWriterLease {
	readonly orgId: string;
	readonly ownerId: string;
	readonly fencingToken: number;
	readonly expiresAt: string;
}

export interface SubscriptionRecord {
	readonly id: string;
	readonly orgId: string;
	readonly provider: string;
	readonly providerCustomerId: string;
	readonly providerSubscriptionId: string | null;
	readonly priceId: string;
	readonly status: string;
	readonly currentPeriodStart: string;
	readonly currentPeriodEnd: string;
	readonly cancelAtPeriodEnd: boolean;
	readonly createdAt: string;
}

export interface UsageEventRecord {
	readonly id: string;
	readonly orgId: string;
	readonly storyId: string | null;
	readonly runId: string | null;
	readonly role: string;
	readonly provider: string;
	readonly model: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedTokens: number;
	readonly costMicros: number;
	readonly currency: string;
	readonly idempotencyKey: string | null;
	readonly createdAt: string;
}

export type AuditActorType = "user" | "system" | "admin" | "api_key";

export interface AuditEventRecord {
	readonly id: string;
	readonly orgId: string | null;
	readonly actorUserId: string | null;
	readonly actorType: AuditActorType;
	readonly action: string;
	readonly targetType: string | null;
	readonly targetId: string | null;
	readonly requestId: string | null;
	readonly ip: string | null;
	readonly userAgent: string | null;
	readonly metadata: Readonly<Record<string, unknown>>;
	readonly createdAt: string;
}

export interface CreateUserInput {
	readonly email: string;
	readonly passwordHash: string | null;
	readonly displayName: string;
	readonly locale?: string;
}

export interface CreateOrgInput {
	readonly slug: string;
	readonly name: string;
	readonly planId?: string;
	readonly region?: string;
}

export interface UpdateOrgInput {
	readonly name?: string;
	readonly planId?: string;
}

export interface CreateTenantInput {
	readonly orgId: string;
	readonly region?: string;
	readonly volumeId?: string;
	readonly schemaVersion: number;
}

export interface RecordUsageInput {
	readonly orgId: string;
	readonly storyId?: string | null;
	readonly runId?: string | null;
	readonly role: string;
	readonly provider: string;
	readonly model: string;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedTokens?: number;
	readonly costMicros: number;
	readonly currency?: string;
	readonly idempotencyKey?: string | null;
}

export interface AppendAuditInput {
	readonly orgId?: string | null;
	readonly actorUserId?: string | null;
	readonly actorType: AuditActorType;
	readonly action: string;
	readonly targetType?: string | null;
	readonly targetId?: string | null;
	readonly requestId?: string | null;
	readonly ip?: string | null;
	readonly userAgent?: string | null;
	readonly metadata?: Readonly<Record<string, unknown>>;
}

export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface WebhookEndpointRecord {
	readonly id: string;
	readonly orgId: string;
	readonly url: string;
	readonly secretKeyId: string;
	readonly secretLast4: string | null;
	readonly enabled: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly disabledAt: string | null;
}

export interface CreateWebhookEndpointInput {
	readonly id?: string;
	readonly orgId: string;
	readonly url: string;
	readonly secretCiphertext: string;
	readonly secretKeyId: string;
	readonly secretLast4?: string | null;
}

export interface WebhookDeliveryRecord {
	readonly id: string;
	readonly orgId: string;
	readonly endpointId: string;
	readonly eventId: string;
	readonly kind: string;
	readonly status: WebhookDeliveryStatus;
	readonly attempts: number;
	readonly lastStatusCode: number | null;
	readonly lastError: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

/** 只供 worker 解密投递使用；列表/API 不返回密文。 */
export interface WebhookEndpointSecretRecord {
	readonly id: string;
	readonly orgId: string;
	readonly url: string;
	readonly secretCiphertext: string;
	readonly secretKeyId: string;
}

export interface RecordWebhookDeliveryInput {
	readonly orgId: string;
	readonly endpointId: string;
	readonly eventId: string;
	readonly kind: string;
	readonly status: "delivered" | "failed";
	readonly lastStatusCode?: number | null;
	readonly lastError?: string | null;
}

/** 控制面仓储的最小接口；生产实现走 Postgres，测试用内存实现。 */
export interface ControlPlaneStore {
	createUser(input: CreateUserInput): Promise<UserRecord>;
	findUserByEmail(email: string): Promise<UserRecord | null>;
	getUser(id: string): Promise<UserRecord | null>;
	createOrg(input: CreateOrgInput): Promise<OrgRecord>;
	getOrg(id: string): Promise<OrgRecord | null>;
	getOrgBySlug(slug: string): Promise<OrgRecord | null>;
	updateOrg(id: string, input: UpdateOrgInput): Promise<OrgRecord | null>;
	listOrgsForUser(userId: string): Promise<readonly OrgRecord[]>;
	addMembership(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord>;
	getMembership(
		orgId: string,
		userId: string,
	): Promise<MembershipRecord | null>;
	updateMembershipRole(
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord | null>;
	removeMembership(orgId: string, userId: string): Promise<boolean>;
	listMemberships(orgId: string): Promise<readonly MembershipRecord[]>;
	createTenant(input: CreateTenantInput): Promise<TenantRecord>;
	getTenant(orgId: string): Promise<TenantRecord | null>;
	/** 租户库单写者租约；被其他实例持有时返回 null。 */
	acquireTenantWriterLease(
		orgId: string,
		ownerId: string,
		ttlMs: number,
	): Promise<TenantWriterLease | null>;
	renewTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
		ttlMs: number,
	): Promise<TenantWriterLease | null>;
	releaseTenantWriterLease(
		orgId: string,
		ownerId: string,
		fencingToken: number,
	): Promise<void>;
	recordUsage(input: RecordUsageInput): Promise<UsageEventRecord>;
	listUsage(
		orgId: string,
		options?: {
			readonly limit?: number;
			readonly before?: string | null;
			readonly beforeId?: string | null;
		},
	): Promise<readonly UsageEventRecord[]>;
	appendAudit(input: AppendAuditInput): Promise<AuditEventRecord>;
	listAudit(
		orgId: string,
		options?: {
			readonly limit?: number;
			readonly before?: string | null;
			readonly beforeId?: string | null;
		},
	): Promise<readonly AuditEventRecord[]>;
	createWebhookEndpoint(
		input: CreateWebhookEndpointInput,
	): Promise<WebhookEndpointRecord>;
	listWebhookEndpoints(
		orgId: string,
		options?: { readonly includeDisabled?: boolean },
	): Promise<readonly WebhookEndpointRecord[]>;
	getWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null>;
	listWebhookEndpointSecrets(
		orgId: string,
	): Promise<readonly WebhookEndpointSecretRecord[]>;
	disableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null>;
	enableWebhookEndpoint(
		orgId: string,
		id: string,
	): Promise<WebhookEndpointRecord | null>;
	recordWebhookDelivery(
		input: RecordWebhookDeliveryInput,
	): Promise<WebhookDeliveryRecord>;
	getWebhookDelivery(
		orgId: string,
		endpointId: string,
		deliveryId: string,
	): Promise<WebhookDeliveryRecord | null>;
	/**
	 * 按最近 updated_at 倒序统计连续失败条数；成功即中断。
	 * 自动停用阈值由 worker 配置，仓储只提供事实。
	 */
	countConsecutiveWebhookFailures(
		orgId: string,
		endpointId: string,
		limit?: number,
	): Promise<number>;
	listWebhookDeliveries(
		orgId: string,
		endpointId: string,
		options?: { readonly limit?: number },
	): Promise<readonly WebhookDeliveryRecord[]>;
}
