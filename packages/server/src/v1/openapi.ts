import {
	V1AssetPageSchema,
	V1AssetSchema,
	V1AuditEventSchema,
	V1AuditPageSchema,
	V1AuthTokenSchema,
	V1CreateMemberRequestSchema,
	V1CreateStoryRequestSchema,
	V1CreateWebhookEndpointRequestSchema,
	V1CreatedWebhookEndpointSchema,
	V1ErrorSchema,
	V1HealthSchema,
	V1LoginRequestSchema,
	V1MeSchema,
	V1MemberPageSchema,
	V1MembershipSchema,
	V1OrgListSchema,
	V1OrgSchema,
	V1ReadySchema,
	V1RecordUsageRequestSchema,
	V1RegisterRequestSchema,
	V1StorageUsageSchema,
	V1StoryAuditPageSchema,
	V1StoryPageSchema,
	V1StorySchema,
	V1TenantRecordSchema,
	V1UpdateMemberRequestSchema,
	V1UpdateOrgRequestSchema,
	V1UpdateStoryRequestSchema,
	V1UsageEventSchema,
	V1UsagePageSchema,
	V1UserSchema,
	V1WebhookDeliveryPageSchema,
	V1WebhookDeliverySchema,
	V1WebhookEndpointPageSchema,
	V1WebhookEndpointSchema,
	V1WebhookReplaySchema,
} from "@dramaticer/protocol";
import { z } from "zod";

export interface OpenApiDocument {
	readonly openapi: "3.1.0";
	readonly info: {
		readonly title: string;
		readonly version: string;
		readonly description: string;
	};
	readonly servers: readonly { readonly url: string }[];
	readonly paths: Readonly<Record<string, unknown>>;
	readonly components: {
		readonly schemas: Readonly<Record<string, unknown>>;
		readonly securitySchemes: Readonly<Record<string, unknown>>;
	};
}

const SCHEMAS = {
	V1Error: V1ErrorSchema,
	V1Health: V1HealthSchema,
	V1Ready: V1ReadySchema,
	V1User: V1UserSchema,
	V1Org: V1OrgSchema,
	V1OrgList: V1OrgListSchema,
	V1Me: V1MeSchema,
	V1AuthToken: V1AuthTokenSchema,
	V1RegisterRequest: V1RegisterRequestSchema,
	V1LoginRequest: V1LoginRequestSchema,
	V1CreateMemberRequest: V1CreateMemberRequestSchema,
	V1UpdateMemberRequest: V1UpdateMemberRequestSchema,
	V1UpdateOrgRequest: V1UpdateOrgRequestSchema,
	V1Membership: V1MembershipSchema,
	V1MemberPage: V1MemberPageSchema,
	V1Story: V1StorySchema,
	V1StoryPage: V1StoryPageSchema,
	V1StoryAuditPage: V1StoryAuditPageSchema,
	V1CreateStoryRequest: V1CreateStoryRequestSchema,
	V1UpdateStoryRequest: V1UpdateStoryRequestSchema,
	V1Asset: V1AssetSchema,
	V1AssetPage: V1AssetPageSchema,
	V1TenantRecord: V1TenantRecordSchema,
	V1UsageEvent: V1UsageEventSchema,
	V1UsagePage: V1UsagePageSchema,
	V1StorageUsage: V1StorageUsageSchema,
	V1RecordUsageRequest: V1RecordUsageRequestSchema,
	V1AuditEvent: V1AuditEventSchema,
	V1AuditPage: V1AuditPageSchema,
	V1WebhookEndpoint: V1WebhookEndpointSchema,
	V1WebhookEndpointPage: V1WebhookEndpointPageSchema,
	V1CreatedWebhookEndpoint: V1CreatedWebhookEndpointSchema,
	V1CreateWebhookEndpointRequest: V1CreateWebhookEndpointRequestSchema,
	V1WebhookDelivery: V1WebhookDeliverySchema,
	V1WebhookDeliveryPage: V1WebhookDeliveryPageSchema,
	V1WebhookReplay: V1WebhookReplaySchema,
} as const;

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
	const generated = z.toJSONSchema(schema, {
		target: "draft-2020-12",
		io: "output",
		unrepresentable: "any",
	}) as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(generated).filter(([key]) => key !== "$schema"),
	);
}

function ref(name: keyof typeof SCHEMAS): { readonly $ref: string } {
	return { $ref: `#/components/schemas/${name}` };
}

function jsonResponse(name: keyof typeof SCHEMAS, description: string) {
	return {
		description,
		content: { "application/json": { schema: ref(name) } },
	};
}

function errorResponses(...statuses: readonly string[]) {
	return Object.fromEntries(
		statuses.map((status) => [status, jsonResponse("V1Error", "统一错误响应")]),
	);
}

function body(name: keyof typeof SCHEMAS) {
	return {
		required: true,
		content: { "application/json": { schema: ref(name) } },
	};
}

function protectedOperation(
	summary: string,
	options: {
		readonly body?: keyof typeof SCHEMAS;
		readonly response?: keyof typeof SCHEMAS;
		readonly responseDescription?: string;
		readonly errors?: readonly string[];
		readonly parameters?: readonly unknown[];
		readonly status?: string;
	} = {},
) {
	return {
		summary,
		security: [{ bearerAuth: [] }],
		...(options.parameters === undefined
			? {}
			: { parameters: options.parameters }),
		...(options.body === undefined ? {} : { requestBody: body(options.body) }),
		responses: {
			[options.status ?? "200"]: jsonResponse(
				options.response ?? "V1Me",
				options.responseDescription ?? "成功",
			),
			...errorResponses(
				...(options.errors ?? ["400", "401", "403", "404", "429", "500"]),
			),
		},
	};
}

const ORG_ID = {
	name: "orgId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const USER_ID = {
	name: "userId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const STORY_ID = {
	name: "storyId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const ASSET_ID = {
	name: "assetId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const WEBHOOK_ID = {
	name: "webhookId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const DELIVERY_ID = {
	name: "deliveryId",
	in: "path",
	required: true,
	schema: { type: "string", minLength: 1 },
} as const;

const CURSOR_PARAMS = [
	{
		name: "limit",
		in: "query",
		required: false,
		schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
	},
	{ name: "cursor", in: "query", required: false, schema: { type: "string" } },
] as const;

/** 从 protocol 的 v1 Zod schema 生成 OpenAPI 3.1 文档，避免手写漂移。 */
export function buildOpenApiDocument(
	version = "0.1.0",
	serverUrl = "/",
): OpenApiDocument {
	const schemas = Object.fromEntries(
		Object.entries(SCHEMAS).map(([name, schema]) => [name, jsonSchema(schema)]),
	);
	return {
		openapi: "3.1.0",
		info: {
			title: "Dramaticer API",
			version,
			description:
				"控制面与租户数据面的 v1 接口。认证使用 Bearer 会话令牌；写操作支持 Idempotency-Key 与 If-Match。",
		},
		servers: [{ url: serverUrl }],
		paths: {
			"/api/v1/health": {
				get: {
					summary: "存活探针",
					security: [],
					responses: { "200": jsonResponse("V1Health", "进程存活") },
				},
			},
			"/api/v1/ready": {
				get: {
					summary: "就绪探针",
					security: [],
					responses: {
						"200": jsonResponse("V1Ready", "依赖可用"),
						"503": jsonResponse("V1Ready", "依赖降级"),
					},
				},
			},
			"/api/v1/openapi.json": {
				get: {
					summary: "OpenAPI 3.1 文档",
					security: [],
					responses: {
						"200": {
							description: "OpenAPI 文档",
							content: { "application/json": { schema: { type: "object" } } },
						},
					},
				},
			},
			"/api/v1/auth/register": {
				post: {
					summary: "注册用户与默认组织",
					security: [],
					requestBody: body("V1RegisterRequest"),
					responses: {
						"201": jsonResponse("V1AuthToken", "注册成功"),
						...errorResponses("400", "409", "429", "500"),
					},
				},
			},
			"/api/v1/auth/login": {
				post: {
					summary: "登录并签发会话令牌",
					security: [],
					requestBody: body("V1LoginRequest"),
					responses: {
						"200": jsonResponse("V1AuthToken", "登录成功"),
						...errorResponses("400", "401", "429", "500"),
					},
				},
			},
			"/api/v1/me": {
				get: protectedOperation("当前用户与组织", {
					response: "V1Me",
					errors: ["401", "500"],
				}),
			},
			"/api/v1/orgs": {
				get: protectedOperation("当前用户加入的组织", {
					response: "V1OrgList",
					errors: ["401", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}": {
				get: {
					...protectedOperation("读取组织", {
						response: "V1Org",
						parameters: [ORG_ID],
					}),
					responses: {
						"200": {
							...jsonResponse("V1Org", "组织"),
							headers: {
								ETag: {
									schema: { type: "string" },
									description: "用于 If-Match",
								},
							},
						},
						...errorResponses("401", "403", "404", "500"),
					},
				},
				patch: protectedOperation("更新组织（If-Match 必填）", {
					body: "V1UpdateOrgRequest",
					response: "V1Org",
					parameters: [ORG_ID],
					errors: ["400", "401", "403", "404", "412", "428", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/members": {
				get: protectedOperation("列出成员", {
					response: "V1MemberPage",
					parameters: [ORG_ID, ...CURSOR_PARAMS],
				}),
				post: protectedOperation("添加成员", {
					body: "V1CreateMemberRequest",
					response: "V1Membership",
					responseDescription: "成员已加入",
					parameters: [ORG_ID],
					errors: ["400", "401", "403", "404", "409", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/members/{userId}": {
				patch: protectedOperation("修改成员角色", {
					body: "V1UpdateMemberRequest",
					response: "V1Membership",
					parameters: [ORG_ID, USER_ID],
					errors: ["400", "401", "403", "404", "409", "500"],
				}),
				delete: {
					summary: "移除成员",
					security: [{ bearerAuth: [] }],
					parameters: [ORG_ID, USER_ID],
					responses: {
						"204": { description: "成员已移除" },
						...errorResponses("401", "403", "404", "409", "500"),
					},
				},
			},
			"/api/v1/orgs/{orgId}/tenant": {
				get: protectedOperation("租户数据库状态", {
					response: "V1TenantRecord",
					parameters: [ORG_ID],
					errors: ["401", "403", "404", "503", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/stories": {
				get: protectedOperation("列出故事", {
					response: "V1StoryPage",
					parameters: [ORG_ID, ...CURSOR_PARAMS],
				}),
				post: protectedOperation("创建故事", {
					body: "V1CreateStoryRequest",
					response: "V1Story",
					responseDescription: "故事已创建",
					parameters: [ORG_ID],
					status: "201",
					errors: ["400", "401", "403", "404", "503", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/stories/{storyId}": {
				get: {
					...protectedOperation("读取故事", {
						response: "V1Story",
						parameters: [ORG_ID, STORY_ID],
					}),
					responses: {
						"200": {
							...jsonResponse("V1Story", "故事"),
							headers: {
								ETag: {
									schema: { type: "string" },
									description: "用于 If-Match",
								},
							},
						},
						...errorResponses("401", "403", "404", "503", "500"),
					},
				},
				patch: protectedOperation("重命名故事（If-Match 必填）", {
					body: "V1UpdateStoryRequest",
					response: "V1Story",
					parameters: [ORG_ID, STORY_ID],
					errors: ["400", "401", "403", "404", "412", "428", "503", "500"],
				}),
				delete: {
					summary: "归档故事",
					security: [{ bearerAuth: [] }],
					parameters: [ORG_ID, STORY_ID],
					responses: {
						"204": { description: "故事已归档" },
						...errorResponses("401", "403", "404", "503", "500"),
					},
				},
			},
			"/api/v1/orgs/{orgId}/stories/{storyId}/audit": {
				get: protectedOperation("故事审计", {
					response: "V1StoryAuditPage",
					parameters: [ORG_ID, STORY_ID, ...CURSOR_PARAMS],
				}),
			},
			"/api/v1/orgs/{orgId}/stories/{storyId}/assets": {
				get: protectedOperation("列出故事对象", {
					response: "V1AssetPage",
					parameters: [ORG_ID, STORY_ID, ...CURSOR_PARAMS],
				}),
				post: {
					summary: "上传故事对象（请求体为原始字节，Content-Type 必填）",
					security: [{ bearerAuth: [] }],
					parameters: [ORG_ID, STORY_ID],
					requestBody: {
						required: true,
						content: {
							"application/octet-stream": {
								schema: { type: "string", format: "binary" },
							},
						},
					},
					responses: {
						"201": jsonResponse("V1Asset", "对象已上传"),
						...errorResponses("400", "401", "403", "404", "413", "503", "500"),
					},
				},
			},
			"/api/v1/orgs/{orgId}/stories/{storyId}/assets/{assetId}": {
				get: {
					summary: "下载故事对象",
					security: [{ bearerAuth: [] }],
					parameters: [ORG_ID, STORY_ID, ASSET_ID],
					responses: {
						"200": {
							description: "对象内容",
							content: {
								"application/octet-stream": {
									schema: { type: "string", format: "binary" },
								},
							},
						},
						...errorResponses("401", "403", "404", "503", "500"),
					},
				},
			},
			"/api/v1/orgs/{orgId}/usage": {
				get: protectedOperation("列出用量事件", {
					response: "V1UsagePage",
					parameters: [ORG_ID, ...CURSOR_PARAMS],
				}),
				post: protectedOperation("记录用量（Idempotency-Key 必填）", {
					body: "V1RecordUsageRequest",
					response: "V1UsageEvent",
					parameters: [ORG_ID],
					errors: ["400", "401", "403", "404", "409", "429", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/storage-usage": {
				get: protectedOperation("查询租户对象存储用量", {
					response: "V1StorageUsage",
					parameters: [ORG_ID],
				}),
			},
			"/api/v1/orgs/{orgId}/audit": {
				get: protectedOperation("列出审计事件", {
					response: "V1AuditPage",
					parameters: [ORG_ID, ...CURSOR_PARAMS],
				}),
			},
			"/api/v1/orgs/{orgId}/webhooks": {
				get: protectedOperation("列出 webhook 订阅", {
					response: "V1WebhookEndpointPage",
					parameters: [ORG_ID, ...CURSOR_PARAMS],
				}),
				post: protectedOperation("创建 webhook 订阅（密钥仅返回一次）", {
					body: "V1CreateWebhookEndpointRequest",
					response: "V1CreatedWebhookEndpoint",
					responseDescription: "订阅已创建",
					parameters: [ORG_ID],
					status: "201",
					errors: ["400", "401", "403", "404", "503", "500"],
				}),
			},
			"/api/v1/orgs/{orgId}/webhooks/{webhookId}": {
				get: protectedOperation("读取 webhook 订阅", {
					response: "V1WebhookEndpoint",
					parameters: [ORG_ID, WEBHOOK_ID],
				}),
				delete: {
					summary: "停用 webhook 订阅",
					security: [{ bearerAuth: [] }],
					parameters: [ORG_ID, WEBHOOK_ID],
					responses: {
						"204": { description: "订阅已停用" },
						...errorResponses("401", "403", "404", "500"),
					},
				},
			},
			"/api/v1/orgs/{orgId}/webhooks/{webhookId}/deliveries": {
				get: protectedOperation("列出 webhook 投递记录", {
					response: "V1WebhookDeliveryPage",
					parameters: [ORG_ID, WEBHOOK_ID],
				}),
			},
			"/api/v1/orgs/{orgId}/webhooks/{webhookId}/enable": {
				post: protectedOperation("恢复已停用的 webhook 订阅", {
					response: "V1WebhookEndpoint",
					parameters: [ORG_ID, WEBHOOK_ID],
				}),
			},
			"/api/v1/orgs/{orgId}/webhooks/{webhookId}/deliveries/{deliveryId}/replay":
				{
					post: protectedOperation(
						"重放一条 webhook 投递（复制原 outbox 事件）",
						{
							response: "V1WebhookReplay",
							responseDescription: "已追加新的 outbox 事件",
							parameters: [ORG_ID, WEBHOOK_ID, DELIVERY_ID],
							status: "202",
							errors: ["400", "401", "403", "404", "409", "500"],
						},
					),
				},
			"/api/v1/metrics": {
				get: {
					summary: "Prometheus 指标",
					security: [],
					responses: {
						"200": {
							description: "Prometheus 文本格式",
							content: {
								"text/plain": { schema: { type: "string" } },
							},
						},
					},
				},
			},
		},
		components: {
			schemas,
			securitySchemes: {
				bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
			},
		},
	};
}

export type V1SchemaName = keyof typeof SCHEMAS;

export interface OpenApiOperationSummary {
	readonly method: string;
	readonly path: string;
	readonly requiresAuth: boolean;
}

const HTTP_METHODS = new Set([
	"get",
	"put",
	"post",
	"delete",
	"patch",
	"head",
	"options",
]);

/** 文档中的所有操作；用于与路由表做一致性测试，避免手写文档漂移。 */
export function listOpenApiOperations(
	version = "0.1.0",
): readonly OpenApiOperationSummary[] {
	const document = buildOpenApiDocument(version);
	const operations: OpenApiOperationSummary[] = [];
	for (const [path, item] of Object.entries(document.paths)) {
		if (typeof item !== "object" || item === null) continue;
		for (const [method, operation] of Object.entries(
			item as Record<string, unknown>,
		)) {
			if (!HTTP_METHODS.has(method)) continue;
			const security =
				typeof operation === "object" && operation !== null
					? (operation as { security?: readonly unknown[] }).security
					: undefined;
			operations.push({
				method: method.toUpperCase(),
				path,
				requiresAuth: Array.isArray(security) && security.length > 0,
			});
		}
	}
	return operations;
}
