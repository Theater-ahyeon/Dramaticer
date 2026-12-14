import { z } from "zod";
import { API_ERROR_CODES } from "./errors.js";

/** `/api/v1` 的统一错误响应；比旧接口多 requestId 与 retryable 两个字段。 */
export const V1ErrorBodySchema = z.object({
	code: z.enum(API_ERROR_CODES),
	message: z.string().min(1),
	details: z.unknown().optional(),
	requestId: z.string().min(1),
	retryable: z.boolean(),
});

export const V1ErrorSchema = z.object({
	error: V1ErrorBodySchema,
});

/** v1 角色；与 AGENTS.md 的 RBAC 矩阵一致。 */
export const V1RoleSchema = z.enum([
	"owner",
	"admin",
	"editor",
	"viewer",
	"billing",
]);

export type V1Role = z.infer<typeof V1RoleSchema>;

export const V1HealthSchema = z.object({
	status: z.literal("ok"),
	service: z.literal("dramaticer"),
	version: z.string().min(1),
	uptimeSeconds: z.number().nonnegative(),
	now: z.string().min(1),
});

export const V1ReadyCheckSchema = z.object({
	name: z.string().min(1),
	ok: z.boolean(),
	detail: z.string().optional(),
});

export const V1ReadySchema = z.object({
	status: z.enum(["ready", "degraded"]),
	checks: z.array(V1ReadyCheckSchema),
});

export const V1UserSchema = z.object({
	id: z.string().min(1),
	email: z.string().email(),
	displayName: z.string().min(1),
	status: z.enum(["active", "suspended", "deleted"]),
	createdAt: z.string().min(1),
});

export const V1OrgSchema = z.object({
	id: z.string().min(1),
	slug: z.string().min(1),
	name: z.string().min(1),
	planId: z.string().min(1),
	region: z.string().min(1),
	status: z.enum(["active", "past_due", "suspended", "deleted"]),
	createdAt: z.string().min(1),
});

export const V1MembershipSchema = z.object({
	orgId: z.string().min(1),
	userId: z.string().min(1),
	role: V1RoleSchema,
	createdAt: z.string().min(1),
});

export const V1OrgMembershipSchema = z.object({
	org: V1OrgSchema,
	role: V1RoleSchema,
});

export const V1OrgListSchema = z.array(V1OrgMembershipSchema);

export const V1MeSchema = z.object({
	user: V1UserSchema,
	orgs: z.array(V1OrgMembershipSchema),
});

export const V1RegisterRequestSchema = z.object({
	email: z.string().email(),
	password: z.string().min(12).max(256),
	displayName: z.string().min(1).max(80),
	orgName: z.string().min(1).max(80).optional(),
});

export const V1LoginRequestSchema = z.object({
	email: z.string().email(),
	password: z.string().min(1).max(256),
});

export const V1AuthTokenSchema = z.object({
	token: z.string().min(1),
	expiresAt: z.string().min(1),
	user: V1UserSchema,
	orgs: z.array(V1OrgMembershipSchema),
});

export const V1CreateMemberRequestSchema = z.object({
	email: z.string().email(),
	role: V1RoleSchema,
});

export const V1UpdateMemberRequestSchema = z.object({
	role: V1RoleSchema,
});

export const V1StorySchema = z.object({
	id: z.string().min(1),
	title: z.string().min(1),
	createdAt: z.string().min(1),
	cardId: z.string().min(1).optional(),
});

export const V1CreateStoryRequestSchema = z.object({
	title: z.string().min(1).max(200),
});

export const V1UpdateStoryRequestSchema = z.object({
	title: z.string().min(1).max(200),
});

export const V1StoryAuditEventSchema = z.object({
	id: z.string().min(1),
	storyId: z.string().min(1),
	actor: z.string().min(1),
	action: z.string().min(1),
	target: z.string().nullable(),
	beforeHash: z.string().nullable(),
	afterHash: z.string().nullable(),
	requestId: z.string().nullable(),
	createdAt: z.string().min(1),
});

export const V1AssetSchema = z.object({
	id: z.string().min(1),
	sha256: z.string().min(1),
	sizeBytes: z.number().int().nonnegative(),
	mime: z.string().min(1),
	createdAt: z.string().min(1),
});

export const V1TenantRecordSchema = z.object({
	orgId: z.string().min(1),
	region: z.string().min(1),
	volumeId: z.string().min(1),
	schemaVersion: z.number().int().nonnegative(),
	status: z.enum(["provisioning", "ready", "migrating", "disabled"]),
	leaseOwner: z.string().nullable(),
	leaseExpiresAt: z.string().nullable(),
});

export const V1UsageEventSchema = z.object({
	id: z.string().min(1),
	orgId: z.string().min(1),
	storyId: z.string().nullable(),
	runId: z.string().nullable(),
	role: z.string().min(1),
	provider: z.string().min(1),
	model: z.string().min(1),
	inputTokens: z.number().int().nonnegative(),
	outputTokens: z.number().int().nonnegative(),
	cachedTokens: z.number().int().nonnegative(),
	costMicros: z.number().int().nonnegative(),
	currency: z.string().min(1),
	createdAt: z.string().min(1),
});

export const V1RecordUsageRequestSchema = z.object({
	storyId: z.string().min(1).nullable().optional(),
	runId: z.string().min(1).nullable().optional(),
	role: z.string().min(1).max(40),
	provider: z.string().min(1).max(80),
	model: z.string().min(1).max(120),
	inputTokens: z.number().int().nonnegative(),
	outputTokens: z.number().int().nonnegative(),
	cachedTokens: z.number().int().nonnegative().optional(),
	costMicros: z.number().int().nonnegative(),
	currency: z.string().min(1).max(8).optional(),
});

export const V1AuditEventSchema = z.object({
	id: z.string().min(1),
	orgId: z.string().nullable(),
	actorUserId: z.string().nullable(),
	actorType: z.string().min(1),
	action: z.string().min(1),
	targetType: z.string().nullable(),
	targetId: z.string().nullable(),
	requestId: z.string().nullable(),
	createdAt: z.string().min(1),
});

/** 统一游标分页响应。 */
export function v1CursorPageSchema<T extends z.ZodType>(item: T) {
	return z.object({
		items: z.array(item),
		nextCursor: z.string().nullable(),
	});
}

export const V1CursorPageMetaSchema = z.object({
	nextCursor: z.string().nullable(),
});

export const V1UsagePageSchema = v1CursorPageSchema(V1UsageEventSchema);
export const V1AuditPageSchema = v1CursorPageSchema(V1AuditEventSchema);

/** 租户对象存储用量；`limitBytes=0` 表示不限额。 */
export const V1StorageUsageSchema = z.object({
	bytes: z.number().int().nonnegative(),
	objects: z.number().int().nonnegative(),
	limitBytes: z.number().int().nonnegative(),
});
export const V1MemberPageSchema = v1CursorPageSchema(V1MembershipSchema);
export const V1StoryPageSchema = v1CursorPageSchema(V1StorySchema);
export const V1StoryAuditPageSchema = v1CursorPageSchema(
	V1StoryAuditEventSchema,
);
export const V1AssetPageSchema = v1CursorPageSchema(V1AssetSchema);

/** webhook 订阅；列表永不返回明文密钥，只暴露末四位。 */
export const V1WebhookEndpointSchema = z.object({
	id: z.string(),
	orgId: z.string(),
	url: z.string(),
	enabled: z.boolean(),
	secretLast4: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

export const V1CreateWebhookEndpointRequestSchema = z.object({
	url: z.string().url().max(2_048),
	secret: z.string().min(16).max(256).optional(),
});

/** 创建响应额外返回一次明文密钥；之后无法再读取。 */
export const V1CreatedWebhookEndpointSchema = V1WebhookEndpointSchema.extend({
	secret: z.string(),
});

export const V1WebhookEndpointPageSchema = v1CursorPageSchema(
	V1WebhookEndpointSchema,
);

export const V1WebhookDeliverySchema = z.object({
	id: z.string(),
	orgId: z.string(),
	endpointId: z.string(),
	eventId: z.string(),
	kind: z.string(),
	status: z.enum(["pending", "delivered", "failed"]),
	attempts: z.number().int().nonnegative(),
	lastStatusCode: z.number().int().nullable(),
	lastError: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

export const V1WebhookDeliveryPageSchema = v1CursorPageSchema(
	V1WebhookDeliverySchema,
);

/** 重放只复制原事件 payload，生成新的 outbox 事件；原投递记录不变。 */
export const V1WebhookReplaySchema = z.object({
	deliveryId: z.string(),
	originalEventId: z.string(),
	eventId: z.string(),
	idempotencyKey: z.string(),
});

export const V1UpdateOrgRequestSchema = z
	.object({
		name: z.string().min(1).max(80).optional(),
		planId: z.string().min(1).max(40).optional(),
	})
	.refine((value) => value.name !== undefined || value.planId !== undefined, {
		message: "至少需要 name 或 planId",
	});

export type V1Error = z.infer<typeof V1ErrorSchema>;
export type V1Health = z.infer<typeof V1HealthSchema>;
export type V1Ready = z.infer<typeof V1ReadySchema>;
export type V1User = z.infer<typeof V1UserSchema>;
export type V1Org = z.infer<typeof V1OrgSchema>;
export type V1Membership = z.infer<typeof V1MembershipSchema>;
export type V1OrgMembership = z.infer<typeof V1OrgMembershipSchema>;
export type V1OrgList = z.infer<typeof V1OrgListSchema>;
export type V1Me = z.infer<typeof V1MeSchema>;
export type V1RegisterRequest = z.infer<typeof V1RegisterRequestSchema>;
export type V1LoginRequest = z.infer<typeof V1LoginRequestSchema>;
export type V1AuthToken = z.infer<typeof V1AuthTokenSchema>;
export type V1CreateMemberRequest = z.infer<typeof V1CreateMemberRequestSchema>;
export type V1UpdateMemberRequest = z.infer<typeof V1UpdateMemberRequestSchema>;
export type V1Story = z.infer<typeof V1StorySchema>;
export type V1CreateStoryRequest = z.infer<typeof V1CreateStoryRequestSchema>;
export type V1UpdateStoryRequest = z.infer<typeof V1UpdateStoryRequestSchema>;
export type V1StoryAuditEvent = z.infer<typeof V1StoryAuditEventSchema>;
export type V1StoryPage = z.infer<typeof V1StoryPageSchema>;
export type V1StoryAuditPage = z.infer<typeof V1StoryAuditPageSchema>;
export type V1Asset = z.infer<typeof V1AssetSchema>;
export type V1AssetPage = z.infer<typeof V1AssetPageSchema>;
export type V1TenantRecord = z.infer<typeof V1TenantRecordSchema>;
export type V1UsageEvent = z.infer<typeof V1UsageEventSchema>;
export type V1RecordUsageRequest = z.infer<typeof V1RecordUsageRequestSchema>;
export type V1AuditEvent = z.infer<typeof V1AuditEventSchema>;
export type V1UsagePage = z.infer<typeof V1UsagePageSchema>;
export type V1StorageUsage = z.infer<typeof V1StorageUsageSchema>;
export type V1AuditPage = z.infer<typeof V1AuditPageSchema>;
export type V1MemberPage = z.infer<typeof V1MemberPageSchema>;
export type V1UpdateOrgRequest = z.infer<typeof V1UpdateOrgRequestSchema>;
export type V1WebhookEndpoint = z.infer<typeof V1WebhookEndpointSchema>;
export type V1CreateWebhookEndpointRequest = z.infer<
	typeof V1CreateWebhookEndpointRequestSchema
>;
export type V1CreatedWebhookEndpoint = z.infer<
	typeof V1CreatedWebhookEndpointSchema
>;
export type V1WebhookEndpointPage = z.infer<typeof V1WebhookEndpointPageSchema>;
export type V1WebhookDelivery = z.infer<typeof V1WebhookDeliverySchema>;
export type V1WebhookDeliveryPage = z.infer<typeof V1WebhookDeliveryPageSchema>;
export type V1WebhookReplay = z.infer<typeof V1WebhookReplaySchema>;
