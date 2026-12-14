import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { URL } from "node:url";
import {
	V1CreateMemberRequestSchema,
	V1CreateStoryRequestSchema,
	V1CreateWebhookEndpointRequestSchema,
	type V1Error,
	V1HealthSchema,
	V1LoginRequestSchema,
	V1RecordUsageRequestSchema,
	V1RegisterRequestSchema,
	type V1Role,
	V1UpdateMemberRequestSchema,
	V1UpdateOrgRequestSchema,
	V1UpdateStoryRequestSchema,
	type V1User,
	type V1WebhookEndpoint,
} from "@dramaticer/protocol";
import type { z } from "zod";
import {
	type AuthContext,
	ControlPlaneError,
	type ControlPlanePermission,
	type OrgContext,
	type WebhookEndpointRecord,
} from "../control-plane/index.js";
import { replayWebhookOutboxEvent } from "../data-plane/webhook-replay.js";
import {
	HttpError,
	readBinaryBody,
	readJsonBody,
	sendEmpty,
	sendJson,
} from "../http.js";
import {
	V1HttpError,
	asV1Error,
	resolveRequestId,
	sendV1Error,
} from "./errors.js";
import { computeEtag, requireIfMatch } from "./etag.js";
import { assertIdempotencyKey, hashIdempotentRequest } from "./idempotency.js";
import { buildOpenApiDocument } from "./openapi.js";
import {
	encodeCursor,
	isAfterCursor,
	parseCursor,
	parseLimit,
	toPage,
} from "./pagination.js";
import type { V1Runtime } from "./runtime.js";

const API_PREFIX = "/api/v1";

function isV1Path(pathname: string): boolean {
	return pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
}

function segmentsFor(pathname: string): string[] {
	const rest = pathname.slice(API_PREFIX.length).replace(/^\/+|\/+$/g, "");
	if (rest.length === 0) return [];
	try {
		return rest.split("/").map((segment) => decodeURIComponent(segment));
	} catch {
		throw new V1HttpError(400, "bad_request", "路径编码不合法");
	}
}

function headerValue(
	headers: Readonly<Record<string, string | string[] | undefined>>,
	name: string,
): string | null {
	const raw = headers[name];
	if (typeof raw === "string" && raw.length > 0) return raw;
	if (Array.isArray(raw) && raw.length > 0) return raw[0] ?? null;
	return null;
}

function publicUser(user: {
	readonly id: string;
	readonly email: string;
	readonly displayName: string;
	readonly status: V1User["status"];
	readonly createdAt: string;
}): V1User {
	return {
		id: user.id,
		email: user.email,
		displayName: user.displayName,
		status: user.status,
		createdAt: user.createdAt,
	};
}

function mapControlPlaneError(error: unknown): unknown {
	if (error instanceof ControlPlaneError) {
		return new V1HttpError(error.status, error.code, error.message, {
			details: error.details,
			retryable: error.status >= 500,
		});
	}
	return error;
}

async function readBody(
	req: IncomingMessage,
	runtime: V1Runtime,
): Promise<unknown> {
	try {
		return await readJsonBody(req, runtime.maxJsonBodyBytes);
	} catch (error) {
		if (error instanceof HttpError) {
			throw new V1HttpError(error.status, error.code, error.message, {
				details: error.details,
			});
		}
		throw error;
	}
}

async function readAssetBody(
	req: IncomingMessage,
	runtime: V1Runtime,
): Promise<Buffer> {
	try {
		return await readBinaryBody(req, runtime.maxAssetBytes);
	} catch (error) {
		if (error instanceof HttpError) {
			throw new V1HttpError(error.status, error.code, error.message, {
				details: error.details,
			});
		}
		throw error;
	}
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
	const result = schema.safeParse(body);
	if (!result.success) {
		throw new V1HttpError(400, "bad_request", "请求体校验失败", {
			details: {
				issues: result.error.issues.map((issue) => ({
					path: issue.path.join("."),
					message: issue.message,
				})),
			},
		});
	}
	return result.data;
}

function sendV1Json(
	res: ServerResponse,
	status: number,
	body: V1Error | object,
	requestId: string,
	headers: Readonly<Record<string, string>> = {},
): void {
	sendJson(res, status, body, {
		"X-Request-Id": requestId,
		...headers,
	});
}

function v1Error(
	status: number,
	code: V1Error["error"]["code"],
	message: string,
): V1HttpError {
	return new V1HttpError(status, code, message);
}

interface RouteContext {
	readonly req: IncomingMessage;
	readonly res: ServerResponse;
	readonly url: URL;
	readonly method: string;
	readonly runtime: V1Runtime;
	readonly requestId: string;
	readonly segments: readonly string[];
}

async function authenticate(ctx: RouteContext): Promise<AuthContext> {
	try {
		return await ctx.runtime.auth.authenticate(ctx.req.headers);
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

async function requireOrg(
	ctx: RouteContext,
	orgId: string,
	permission: ControlPlanePermission,
): Promise<{ auth: AuthContext; org: OrgContext }> {
	const auth = await authenticate(ctx);
	try {
		const org = await ctx.runtime.auth.requireOrg(auth, orgId, permission);
		return { auth, org };
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

function rejectMethod(method: string, allowed: readonly string[]): never {
	throw new V1HttpError(
		405,
		"bad_request",
		`不支持的方法 ${method}；允许 ${allowed.join(", ")}`,
	);
}

function clientKey(req: IncomingMessage): string {
	return req.socket?.remoteAddress ?? "unknown";
}

/** 同一来源连续失败过多时拒绝；按窗口滑动计数，成功登录清零。 */
async function requireLoginBudget(ctx: RouteContext): Promise<void> {
	const check = await ctx.runtime.loginLimiter.check(clientKey(ctx.req));
	if (check.allowed) return;
	ctx.runtime.telemetry.recordCounter("auth_login_throttled_total", 1);
	throw new V1HttpError(
		429,
		"too_many_requests",
		"登录尝试过于频繁，请稍后再试",
		{
			retryable: true,
			retryAfterSeconds: check.retryAfterSeconds,
		},
	);
}

function methodIs(method: string, allowed: readonly string[]): boolean {
	return allowed.includes(method);
}

async function handleAuthRegister(ctx: RouteContext): Promise<void> {
	if (!methodIs(ctx.method, ["POST"])) rejectMethod(ctx.method, ["POST"]);
	if (!ctx.runtime.allowRegistration) {
		throw v1Error(403, "forbidden", "当前部署未开放自助注册");
	}
	await requireLoginBudget(ctx);
	const body = parseBody(
		V1RegisterRequestSchema,
		await readBody(ctx.req, ctx.runtime),
	);
	try {
		const result = await ctx.runtime.auth.register(body);
		ctx.runtime.telemetry.log("info", "用户注册", {
			userId: result.user.id,
			orgId: result.org.id,
			requestId: ctx.requestId,
		});
		sendV1Json(
			ctx.res,
			201,
			{
				token: result.token,
				expiresAt: result.expiresAt,
				user: publicUser(result.user),
				orgs: [{ org: result.org, role: "owner" }],
			},
			ctx.requestId,
		);
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

async function handleAuthLogin(ctx: RouteContext): Promise<void> {
	if (!methodIs(ctx.method, ["POST"])) rejectMethod(ctx.method, ["POST"]);
	await requireLoginBudget(ctx);
	const body = parseBody(
		V1LoginRequestSchema,
		await readBody(ctx.req, ctx.runtime),
	);
	const key = clientKey(ctx.req);
	try {
		const result = await ctx.runtime.auth.login(body.email, body.password);
		await ctx.runtime.loginLimiter.reset(key);
		const orgs = await ctx.runtime.auth.orgsForUser(result.user.id);
		sendV1Json(
			ctx.res,
			200,
			{
				token: result.token,
				expiresAt: result.expiresAt,
				user: publicUser(result.user),
				orgs,
			},
			ctx.requestId,
		);
	} catch (error) {
		// 本次失败照常返回 401；达到阈值后由下一次请求的 check 拒绝。
		if (error instanceof ControlPlaneError && error.status === 401) {
			await ctx.runtime.loginLimiter.recordFailure(key);
			ctx.runtime.telemetry.recordCounter("auth_login_failures_total", 1, {
				reason: "invalid_credentials",
			});
		}
		throw mapControlPlaneError(error);
	}
}

async function handleMe(ctx: RouteContext): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	const auth = await authenticate(ctx);
	const orgs = await ctx.runtime.auth.listOrgs(auth);
	sendV1Json(
		ctx.res,
		200,
		{ user: publicUser(auth.user), orgs },
		ctx.requestId,
	);
}

async function handleOrgCollection(ctx: RouteContext): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	const auth = await authenticate(ctx);
	const orgs = await ctx.runtime.auth.listOrgs(auth);
	sendV1Json(ctx.res, 200, orgs, ctx.requestId);
}

async function handleOrg(ctx: RouteContext, orgId: string): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		const { org } = await requireOrg(ctx, orgId, "org:read");
		sendV1Json(ctx.res, 200, org.org, ctx.requestId, {
			ETag: computeEtag(org.org),
			"Cache-Control": "no-store",
		});
		return;
	}
	if (methodIs(ctx.method, ["PATCH"])) {
		const current = await requireOrg(ctx, orgId, "org:write");
		const etag = computeEtag(current.org.org);
		requireIfMatch(ctx.req, etag);
		const body = parseBody(
			V1UpdateOrgRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		try {
			const updated = await ctx.runtime.auth.updateOrg(
				current.auth,
				orgId,
				body,
			);
			ctx.runtime.telemetry.log("info", "组织更新", {
				orgId,
				userId: current.auth.user.id,
				requestId: ctx.requestId,
			});
			sendV1Json(ctx.res, 200, updated, ctx.requestId, {
				ETag: computeEtag(updated),
			});
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "PATCH"]);
}

async function handleMembers(ctx: RouteContext, orgId: string): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "member:read");
		const limit = parseLimit(ctx.url, 50, 200);
		const cursor = parseCursor(ctx.url);
		const all = await ctx.runtime.store.listMemberships(orgId);
		const filtered = all.filter((membership) =>
			isAfterCursor(
				{ createdAt: membership.createdAt, id: membership.userId },
				cursor,
			),
		);
		const page = filtered.slice(0, limit);
		const last = page[page.length - 1];
		sendV1Json(
			ctx.res,
			200,
			{
				items: page,
				nextCursor:
					filtered.length > limit && last !== undefined
						? encodeCursor(last.createdAt, last.userId)
						: null,
			},
			ctx.requestId,
		);
		return;
	}
	if (methodIs(ctx.method, ["POST"])) {
		const current = await requireOrg(ctx, orgId, "member:write");
		const body = parseBody(
			V1CreateMemberRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		if (body.role === "owner" && current.org.role !== "owner") {
			throw v1Error(403, "forbidden", "只有 owner 可以授予 owner 角色");
		}
		try {
			const membership = await ctx.runtime.auth.addMember(
				current.auth,
				orgId,
				body.email,
				body.role as V1Role,
			);
			ctx.runtime.telemetry.log("info", "成员加入", {
				orgId,
				userId: membership.userId,
				requestId: ctx.requestId,
			});
			sendV1Json(ctx.res, 201, membership, ctx.requestId);
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "POST"]);
}

async function handleMember(
	ctx: RouteContext,
	orgId: string,
	userId: string,
): Promise<void> {
	if (methodIs(ctx.method, ["PATCH"])) {
		const current = await requireOrg(ctx, orgId, "member:write");
		const body = parseBody(
			V1UpdateMemberRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		try {
			const membership = await ctx.runtime.auth.updateMemberRole(
				current.auth,
				orgId,
				userId,
				body.role as V1Role,
			);
			ctx.runtime.telemetry.log("info", "成员角色变更", {
				orgId,
				userId,
				role: body.role,
				requestId: ctx.requestId,
			});
			sendV1Json(ctx.res, 200, membership, ctx.requestId);
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	if (methodIs(ctx.method, ["DELETE"])) {
		const current = await requireOrg(ctx, orgId, "member:write");
		try {
			await ctx.runtime.auth.removeMember(current.auth, orgId, userId);
			ctx.runtime.telemetry.log("info", "成员移除", {
				orgId,
				userId,
				requestId: ctx.requestId,
			});
			sendEmpty(ctx.res, 204, { "X-Request-Id": ctx.requestId });
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["PATCH", "DELETE"]);
}

interface PublicStory {
	readonly id: string;
	readonly title: string;
	readonly createdAt: string;
	readonly cardId?: string;
}

function publicStory(story: PublicStory): PublicStory {
	return {
		id: story.id,
		title: story.title,
		createdAt: story.createdAt,
		...(story.cardId === undefined ? {} : { cardId: story.cardId }),
	};
}

async function handleStories(ctx: RouteContext, orgId: string): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "story:read");
		const limit = parseLimit(ctx.url, 50, 200);
		const cursor = parseCursor(ctx.url);
		const all = await ctx.runtime.stories.list(orgId);
		const filtered = all.filter((story) =>
			isAfterCursor({ createdAt: story.createdAt, id: story.id }, cursor),
		);
		const page = filtered.slice(0, limit);
		const last = page[page.length - 1];
		sendV1Json(
			ctx.res,
			200,
			{
				items: page.map(publicStory),
				nextCursor:
					filtered.length > limit && last !== undefined
						? encodeCursor(last.createdAt, last.id)
						: null,
			},
			ctx.requestId,
		);
		return;
	}
	if (methodIs(ctx.method, ["POST"])) {
		const current = await requireOrg(ctx, orgId, "story:write");
		const body = parseBody(
			V1CreateStoryRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		try {
			const story = await ctx.runtime.stories.create(orgId, body.title, {
				actor: current.auth.user.id,
				requestId: ctx.requestId,
			});
			ctx.runtime.telemetry.log("info", "故事创建", {
				orgId,
				storyId: story.id,
				userId: current.auth.user.id,
				requestId: ctx.requestId,
			});
			ctx.runtime.telemetry.recordCounter("stories_created_total", 1, {
				orgId,
			});
			sendV1Json(ctx.res, 201, publicStory(story), ctx.requestId, {
				ETag: computeEtag(publicStory(story)),
				Location: `/api/v1/orgs/${orgId}/stories/${story.id}`,
			});
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "POST"]);
}

async function handleStory(
	ctx: RouteContext,
	orgId: string,
	storyId: string,
): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "story:read");
		try {
			const story = publicStory(await ctx.runtime.stories.get(orgId, storyId));
			sendV1Json(ctx.res, 200, story, ctx.requestId, {
				ETag: computeEtag(story),
				"Cache-Control": "no-store",
			});
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	if (methodIs(ctx.method, ["PATCH"])) {
		const current = await requireOrg(ctx, orgId, "story:write");
		try {
			const existing = publicStory(
				await ctx.runtime.stories.get(orgId, storyId),
			);
			requireIfMatch(ctx.req, computeEtag(existing));
			const body = parseBody(
				V1UpdateStoryRequestSchema,
				await readBody(ctx.req, ctx.runtime),
			);
			const story = publicStory(
				await ctx.runtime.stories.rename(orgId, storyId, body.title, {
					actor: current.auth.user.id,
					requestId: ctx.requestId,
				}),
			);
			ctx.runtime.telemetry.log("info", "故事更新", {
				orgId,
				storyId,
				userId: current.auth.user.id,
				requestId: ctx.requestId,
			});
			sendV1Json(ctx.res, 200, story, ctx.requestId, {
				ETag: computeEtag(story),
			});
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	if (methodIs(ctx.method, ["DELETE"])) {
		const current = await requireOrg(ctx, orgId, "story:write");
		try {
			await ctx.runtime.stories.archive(orgId, storyId, {
				actor: current.auth.user.id,
				requestId: ctx.requestId,
			});
			ctx.runtime.telemetry.log("info", "故事归档", {
				orgId,
				storyId,
				userId: current.auth.user.id,
				requestId: ctx.requestId,
			});
			sendEmpty(ctx.res, 204, { "X-Request-Id": ctx.requestId });
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "PATCH", "DELETE"]);
}

async function handleStoryAudit(
	ctx: RouteContext,
	orgId: string,
	storyId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	await requireOrg(ctx, orgId, "story:read");
	const limit = parseLimit(ctx.url, 50, 200);
	const cursor = parseCursor(ctx.url);
	try {
		const all = await ctx.runtime.stories.listAudit(orgId, storyId);
		const filtered = all.filter((entry) =>
			isAfterCursor({ createdAt: entry.createdAt, id: entry.id }, cursor),
		);
		sendV1Json(ctx.res, 200, toPage(filtered, limit), ctx.requestId);
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

interface PublicAsset {
	readonly id: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly mime: string;
	readonly createdAt: string;
}

function publicAsset(asset: PublicAsset): PublicAsset {
	return {
		id: asset.id,
		sha256: asset.sha256,
		sizeBytes: asset.sizeBytes,
		mime: asset.mime,
		createdAt: asset.createdAt,
	};
}

async function handleAssets(
	ctx: RouteContext,
	orgId: string,
	storyId: string,
): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "story:read");
		const limit = parseLimit(ctx.url, 50, 200);
		const cursor = parseCursor(ctx.url);
		try {
			const all = await ctx.runtime.stories.listAssets(orgId, storyId);
			const filtered = all.filter((asset) =>
				isAfterCursor({ createdAt: asset.createdAt, id: asset.id }, cursor),
			);
			sendV1Json(ctx.res, 200, toPage(filtered, limit), ctx.requestId);
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	if (methodIs(ctx.method, ["POST"])) {
		const current = await requireOrg(ctx, orgId, "story:write");
		const mime = headerValue(ctx.req.headers, "content-type");
		if (mime === null || mime.trim().length === 0) {
			throw new V1HttpError(400, "bad_request", "上传需要 Content-Type");
		}
		const body = await readAssetBody(ctx.req, ctx.runtime);
		try {
			const asset = publicAsset(
				await ctx.runtime.stories.uploadAsset(orgId, storyId, body, mime, {
					actor: current.auth.user.id,
					requestId: ctx.requestId,
				}),
			);
			ctx.runtime.telemetry.log("info", "故事对象上传", {
				orgId,
				storyId,
				assetId: asset.id,
				sizeBytes: asset.sizeBytes,
				userId: current.auth.user.id,
				requestId: ctx.requestId,
			});
			sendV1Json(ctx.res, 201, asset, ctx.requestId, {
				ETag: computeEtag(asset),
				Location: `/api/v1/orgs/${orgId}/stories/${storyId}/assets/${asset.id}`,
			});
		} catch (error) {
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "POST"]);
}

async function handleAsset(
	ctx: RouteContext,
	orgId: string,
	storyId: string,
	assetId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) {
		rejectMethod(ctx.method, ["GET"]);
	}
	await requireOrg(ctx, orgId, "story:read");
	try {
		const { asset, body } = await ctx.runtime.stories.getAssetBody(
			orgId,
			storyId,
			assetId,
		);
		ctx.res.writeHead(200, {
			"Content-Type": asset.mime,
			"Content-Length": body.length,
			"Content-Disposition": `attachment; filename="${asset.sha256.slice(0, 16)}"`,
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, max-age=3600",
			"X-Request-Id": ctx.requestId,
		});
		ctx.res.end(body);
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

function publicWebhookEndpoint(
	endpoint: WebhookEndpointRecord,
): V1WebhookEndpoint {
	return {
		id: endpoint.id,
		orgId: endpoint.orgId,
		url: endpoint.url,
		enabled: endpoint.enabled,
		secretLast4: endpoint.secretLast4,
		createdAt: endpoint.createdAt,
		updatedAt: endpoint.updatedAt,
	};
}

function assertWebhookUrl(raw: string): string {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		throw new V1HttpError(400, "bad_request", "webhook 地址不是合法 URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new V1HttpError(400, "bad_request", "webhook 地址仅支持 http/https");
	}
	if (parsed.username.length > 0 || parsed.password.length > 0) {
		throw new V1HttpError(400, "bad_request", "webhook 地址不能包含凭据");
	}
	return parsed.toString();
}

async function handleWebhooks(ctx: RouteContext, orgId: string): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "webhook:read");
		const limit = parseLimit(ctx.url, 50, 200);
		const cursor = parseCursor(ctx.url);
		const all = await ctx.runtime.store.listWebhookEndpoints(orgId, {
			includeDisabled: true,
		});
		const filtered = all.filter((endpoint) =>
			isAfterCursor({ createdAt: endpoint.createdAt, id: endpoint.id }, cursor),
		);
		const page = filtered.slice(0, limit);
		const last = page[page.length - 1];
		sendV1Json(
			ctx.res,
			200,
			{
				items: page.map(publicWebhookEndpoint),
				nextCursor:
					filtered.length > limit && last !== undefined
						? encodeCursor(last.createdAt, last.id)
						: null,
			},
			ctx.requestId,
		);
		return;
	}
	if (methodIs(ctx.method, ["POST"])) {
		const current = await requireOrg(ctx, orgId, "webhook:write");
		const cipher = ctx.runtime.webhookSecrets;
		if (cipher === null) {
			throw new V1HttpError(
				503,
				"internal",
				"webhook 密钥加密未配置（DRAMATICER_WEBHOOK_SECRET_KEYS）",
			);
		}
		const body = parseBody(
			V1CreateWebhookEndpointRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		const url = assertWebhookUrl(body.url);
		const endpointId = randomUUID();
		const secret = body.secret ?? randomBytes(32).toString("base64url");
		const encrypted = await cipher.encrypt(secret, { orgId, endpointId });
		const endpoint = await ctx.runtime.store.createWebhookEndpoint({
			id: endpointId,
			orgId,
			url,
			secretCiphertext: encrypted.ciphertext,
			secretKeyId: encrypted.keyId,
			secretLast4: encrypted.last4,
		});
		await ctx.runtime.store.appendAudit({
			orgId,
			actorUserId: current.auth.user.id,
			actorType: "user",
			action: "webhook.endpoint.create",
			targetType: "webhook_endpoint",
			targetId: endpoint.id,
			requestId: ctx.requestId,
		});
		ctx.runtime.telemetry.log("info", "webhook 订阅创建", {
			orgId,
			endpointId: endpoint.id,
			requestId: ctx.requestId,
		});
		sendV1Json(
			ctx.res,
			201,
			{ ...publicWebhookEndpoint(endpoint), secret },
			ctx.requestId,
		);
		return;
	}
	rejectMethod(ctx.method, ["GET", "POST"]);
}

async function handleWebhook(
	ctx: RouteContext,
	orgId: string,
	endpointId: string,
): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "webhook:read");
		const endpoint = await ctx.runtime.store.getWebhookEndpoint(
			orgId,
			endpointId,
		);
		if (endpoint === null) {
			throw new V1HttpError(404, "not_found", "webhook 订阅不存在");
		}
		sendV1Json(ctx.res, 200, publicWebhookEndpoint(endpoint), ctx.requestId);
		return;
	}
	if (methodIs(ctx.method, ["DELETE"])) {
		const current = await requireOrg(ctx, orgId, "webhook:write");
		const endpoint = await ctx.runtime.store.disableWebhookEndpoint(
			orgId,
			endpointId,
		);
		if (endpoint === null) {
			throw new V1HttpError(404, "not_found", "webhook 订阅不存在");
		}
		await ctx.runtime.store.appendAudit({
			orgId,
			actorUserId: current.auth.user.id,
			actorType: "user",
			action: "webhook.endpoint.disable",
			targetType: "webhook_endpoint",
			targetId: endpoint.id,
			requestId: ctx.requestId,
		});
		ctx.runtime.telemetry.log("info", "webhook 订阅停用", {
			orgId,
			endpointId: endpoint.id,
			requestId: ctx.requestId,
		});
		sendEmpty(ctx.res, 204, { "X-Request-Id": ctx.requestId });
		return;
	}
	rejectMethod(ctx.method, ["GET", "DELETE"]);
}

async function handleWebhookDeliveries(
	ctx: RouteContext,
	orgId: string,
	endpointId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	await requireOrg(ctx, orgId, "webhook:read");
	const endpoint = await ctx.runtime.store.getWebhookEndpoint(
		orgId,
		endpointId,
	);
	if (endpoint === null) {
		throw new V1HttpError(404, "not_found", "webhook 订阅不存在");
	}
	const limit = parseLimit(ctx.url, 50, 200);
	const items = await ctx.runtime.store.listWebhookDeliveries(
		orgId,
		endpointId,
		{ limit },
	);
	sendV1Json(ctx.res, 200, { items, nextCursor: null }, ctx.requestId);
}

async function handleWebhookEnable(
	ctx: RouteContext,
	orgId: string,
	endpointId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["POST"])) rejectMethod(ctx.method, ["POST"]);
	const current = await requireOrg(ctx, orgId, "webhook:write");
	const endpoint = await ctx.runtime.store.enableWebhookEndpoint(
		orgId,
		endpointId,
	);
	if (endpoint === null) {
		throw new V1HttpError(404, "not_found", "webhook 订阅不存在");
	}
	await ctx.runtime.store.appendAudit({
		orgId,
		actorUserId: current.auth.user.id,
		actorType: "user",
		action: "webhook.endpoint.enable",
		targetType: "webhook_endpoint",
		targetId: endpoint.id,
		requestId: ctx.requestId,
	});
	ctx.runtime.telemetry.log("info", "webhook 订阅恢复", {
		orgId,
		endpointId: endpoint.id,
		requestId: ctx.requestId,
	});
	sendV1Json(ctx.res, 200, publicWebhookEndpoint(endpoint), ctx.requestId);
}

async function handleWebhookDeliveryReplay(
	ctx: RouteContext,
	orgId: string,
	endpointId: string,
	deliveryId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["POST"])) rejectMethod(ctx.method, ["POST"]);
	const current = await requireOrg(ctx, orgId, "webhook:write");
	const endpoint = await ctx.runtime.store.getWebhookEndpoint(
		orgId,
		endpointId,
	);
	if (endpoint === null) {
		throw new V1HttpError(404, "not_found", "webhook 订阅不存在");
	}
	if (!endpoint.enabled) {
		throw new V1HttpError(409, "conflict", "webhook 订阅已停用，请先恢复");
	}
	const delivery = await ctx.runtime.store.getWebhookDelivery(
		orgId,
		endpointId,
		deliveryId,
	);
	if (delivery === null) {
		throw new V1HttpError(404, "not_found", "webhook 投递记录不存在");
	}
	const rawKey = headerValue(ctx.req.headers, "idempotency-key");
	if (rawKey === null) {
		throw new V1HttpError(
			400,
			"bad_request",
			"重放 webhook 需要 Idempotency-Key 请求头",
		);
	}
	let key: string;
	try {
		key = assertIdempotencyKey(rawKey);
	} catch (error) {
		throw new V1HttpError(400, "bad_request", String(error));
	}
	const scope = `org:${orgId}:webhook-replay:${endpointId}`;
	const requestHash = hashIdempotentRequest(ctx.method, ctx.url.pathname, null);
	const begin = await ctx.runtime.idempotency.begin(scope, key, requestHash);
	if (begin.kind === "conflict") {
		throw new V1HttpError(
			409,
			"idempotency_conflict",
			begin.reason === "hash_mismatch"
				? "同一个 Idempotency-Key 不能用于不同的重放请求"
				: "相同 Idempotency-Key 的请求正在处理中",
			{ retryable: begin.reason === "in_progress" },
		);
	}
	if (begin.kind === "replay") {
		sendV1Json(
			ctx.res,
			begin.record.responseStatus ?? 202,
			begin.record.responseBody as object,
			ctx.requestId,
			{ "Idempotency-Replayed": "true" },
		);
		return;
	}
	try {
		const replayed = await ctx.runtime.stories.withTenantStore(orgId, (store) =>
			replayWebhookOutboxEvent(store, delivery.eventId, delivery.id),
		);
		if (replayed === null) {
			throw new V1HttpError(
				409,
				"conflict",
				"原 outbox 事件已不可用，无法重放",
			);
		}
		const body = {
			deliveryId: delivery.id,
			originalEventId: delivery.eventId,
			eventId: replayed.eventId,
			idempotencyKey: replayed.idempotencyKey,
		};
		await ctx.runtime.store.appendAudit({
			orgId,
			actorUserId: current.auth.user.id,
			actorType: "user",
			action: "webhook.delivery.replay",
			targetType: "webhook_delivery",
			targetId: delivery.id,
			requestId: ctx.requestId,
			metadata: {
				originalEventId: delivery.eventId,
				replayEventId: replayed.eventId,
			},
		});
		ctx.runtime.telemetry.recordCounter("webhook_replay_total", 1, {
			orgId,
			endpointId,
		});
		await ctx.runtime.idempotency.complete(scope, key, 202, body);
		sendV1Json(ctx.res, 202, body, ctx.requestId);
	} catch (error) {
		await ctx.runtime.idempotency.fail(scope, key);
		throw error;
	}
}

async function handleTenant(ctx: RouteContext, orgId: string): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	await requireOrg(ctx, orgId, "tenant:read");
	try {
		const binding = await ctx.runtime.tenants.resolve(orgId);
		sendV1Json(
			ctx.res,
			200,
			{
				orgId,
				region: binding.tenant.region,
				volumeId: binding.tenant.volumeId,
				schemaVersion: binding.tenant.schemaVersion,
				status: binding.tenant.status,
				leaseOwner: binding.tenant.leaseOwner,
				leaseExpiresAt: binding.tenant.leaseExpiresAt,
			},
			ctx.requestId,
		);
	} catch (error) {
		throw mapControlPlaneError(error);
	}
}

async function handleStorageUsage(
	ctx: RouteContext,
	orgId: string,
): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) {
		rejectMethod(ctx.method, ["GET"]);
	}
	await requireOrg(ctx, orgId, "usage:read");
	const usage = await ctx.runtime.stories.storageUsage(orgId);
	sendV1Json(
		ctx.res,
		200,
		{
			bytes: usage.bytes,
			objects: usage.objects,
			limitBytes: ctx.runtime.maxStorageBytes,
		},
		ctx.requestId,
	);
}

async function handleUsage(ctx: RouteContext, orgId: string): Promise<void> {
	if (methodIs(ctx.method, ["GET"])) {
		await requireOrg(ctx, orgId, "usage:read");
		const limit = parseLimit(ctx.url, 50, 200);
		const cursor = parseCursor(ctx.url);
		const items = await ctx.runtime.store.listUsage(orgId, {
			limit: limit + 1,
			before: cursor?.key ?? null,
			beforeId: cursor?.id ?? null,
		});
		sendV1Json(ctx.res, 200, toPage(items, limit), ctx.requestId);
		return;
	}
	if (methodIs(ctx.method, ["POST"])) {
		const current = await requireOrg(ctx, orgId, "usage:write");
		const rawKey = headerValue(ctx.req.headers, "idempotency-key");
		if (rawKey === null) {
			throw new V1HttpError(
				400,
				"bad_request",
				"POST /usage 需要 Idempotency-Key 请求头",
			);
		}
		let key: string;
		try {
			key = assertIdempotencyKey(rawKey);
		} catch (error) {
			throw new V1HttpError(400, "bad_request", String(error));
		}
		const body = parseBody(
			V1RecordUsageRequestSchema,
			await readBody(ctx.req, ctx.runtime),
		);
		const scope = `org:${orgId}:usage`;
		const requestHash = hashIdempotentRequest(
			ctx.method,
			ctx.url.pathname,
			body,
		);
		const begin = await ctx.runtime.idempotency.begin(scope, key, requestHash);
		if (begin.kind === "conflict") {
			throw new V1HttpError(
				409,
				"idempotency_conflict",
				begin.reason === "hash_mismatch"
					? "同一个 Idempotency-Key 不能用于不同请求体"
					: "相同 Idempotency-Key 的请求正在处理中",
				{ retryable: begin.reason === "in_progress" },
			);
		}
		if (begin.kind === "replay") {
			sendV1Json(
				ctx.res,
				begin.record.responseStatus ?? 200,
				begin.record.responseBody as object,
				ctx.requestId,
				{ "Idempotency-Replayed": "true" },
			);
			return;
		}
		try {
			const event = await ctx.runtime.store.recordUsage({
				orgId,
				storyId: body.storyId ?? null,
				runId: body.runId ?? null,
				role: body.role,
				provider: body.provider,
				model: body.model,
				inputTokens: body.inputTokens,
				outputTokens: body.outputTokens,
				cachedTokens: body.cachedTokens ?? 0,
				costMicros: body.costMicros,
				currency: body.currency,
				idempotencyKey: key,
			});
			await ctx.runtime.store.appendAudit({
				orgId,
				actorUserId: current.auth.user.id,
				actorType: "user",
				action: "usage.record",
				targetType: "usage_event",
				targetId: event.id,
				requestId: ctx.requestId,
			});
			await ctx.runtime.idempotency.complete(scope, key, 201, event);
			ctx.runtime.telemetry.recordCounter("usage_events_total", 1, {
				orgId,
				role: body.role,
			});
			sendV1Json(ctx.res, 201, event, ctx.requestId);
		} catch (error) {
			await ctx.runtime.idempotency.fail(scope, key);
			throw mapControlPlaneError(error);
		}
		return;
	}
	rejectMethod(ctx.method, ["GET", "POST"]);
}

async function handleAudit(ctx: RouteContext, orgId: string): Promise<void> {
	if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
	await requireOrg(ctx, orgId, "audit:read");
	const limit = parseLimit(ctx.url, 50, 200);
	const cursor = parseCursor(ctx.url);
	const items = await ctx.runtime.store.listAudit(orgId, {
		limit: limit + 1,
		before: cursor?.key ?? null,
		beforeId: cursor?.id ?? null,
	});
	sendV1Json(
		ctx.res,
		200,
		toPage(
			items.map((event) => ({
				id: event.id,
				orgId: event.orgId,
				actorUserId: event.actorUserId,
				actorType: event.actorType,
				action: event.action,
				targetType: event.targetType,
				targetId: event.targetId,
				requestId: event.requestId,
				createdAt: event.createdAt,
			})),
			limit,
		),
		ctx.requestId,
	);
}

async function route(ctx: RouteContext): Promise<void> {
	const [first, second, third, fourth, fifth, sixth, seventh] = ctx.segments;
	if (first === undefined) {
		throw new V1HttpError(404, "not_found", "没有这个接口");
	}
	if (first === "health") {
		if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
		sendV1Json(
			ctx.res,
			200,
			V1HealthSchema.parse({
				status: "ok",
				service: "dramaticer",
				version: ctx.runtime.version,
				uptimeSeconds: Math.max(
					0,
					Math.floor((Date.now() - ctx.runtime.startedAt) / 1000),
				),
				now: new Date().toISOString(),
			}),
			ctx.requestId,
		);
		return;
	}
	if (first === "ready") {
		if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
		const ready = await ctx.runtime.ready();
		sendV1Json(
			ctx.res,
			ready.status === "ready" ? 200 : 503,
			ready,
			ctx.requestId,
		);
		return;
	}
	if (first === "openapi.json") {
		if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
		sendV1Json(
			ctx.res,
			200,
			buildOpenApiDocument(ctx.runtime.version),
			ctx.requestId,
		);
		return;
	}
	if (first === "metrics") {
		if (!methodIs(ctx.method, ["GET"])) rejectMethod(ctx.method, ["GET"]);
		ctx.res.writeHead(200, {
			"Content-Type": "text/plain; version=0.0.4; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Request-Id": ctx.requestId,
		});
		ctx.res.end(ctx.runtime.telemetry.metricsText());
		return;
	}
	try {
		await ctx.runtime.initialize();
	} catch {
		throw new V1HttpError(503, "internal", "控制面数据库暂不可用");
	}
	if (first === "auth") {
		if (second === "register") {
			await handleAuthRegister(ctx);
			return;
		}
		if (second === "login") {
			await handleAuthLogin(ctx);
			return;
		}
		throw new V1HttpError(404, "not_found", "没有这个认证接口");
	}
	if (first === "me") {
		if (second !== undefined) {
			throw new V1HttpError(404, "not_found", "没有这个接口");
		}
		await handleMe(ctx);
		return;
	}
	if (first === "orgs") {
		if (second === undefined) {
			await handleOrgCollection(ctx);
			return;
		}
		const orgId = second;
		if (third === undefined) {
			await handleOrg(ctx, orgId);
			return;
		}
		if (third === "members") {
			if (fourth === undefined) {
				await handleMembers(ctx, orgId);
				return;
			}
			await handleMember(ctx, orgId, fourth);
			return;
		}
		if (third === "tenant") {
			await handleTenant(ctx, orgId);
			return;
		}
		if (third === "stories") {
			if (fourth === undefined) {
				await handleStories(ctx, orgId);
				return;
			}
			if (fifth === undefined) {
				await handleStory(ctx, orgId, fourth);
				return;
			}
			if (fifth === "audit") {
				await handleStoryAudit(ctx, orgId, fourth);
				return;
			}
			if (fifth === "assets") {
				if (sixth === undefined) {
					await handleAssets(ctx, orgId, fourth);
					return;
				}
				await handleAsset(ctx, orgId, fourth, sixth);
				return;
			}
		}
		if (third === "usage") {
			await handleUsage(ctx, orgId);
			return;
		}
		if (third === "storage-usage") {
			await handleStorageUsage(ctx, orgId);
			return;
		}
		if (third === "audit") {
			await handleAudit(ctx, orgId);
			return;
		}
		if (third === "webhooks") {
			if (fourth === undefined) {
				await handleWebhooks(ctx, orgId);
				return;
			}
			if (fifth === undefined) {
				await handleWebhook(ctx, orgId, fourth);
				return;
			}
			if (fifth === "enable") {
				await handleWebhookEnable(ctx, orgId, fourth);
				return;
			}
			if (fifth === "deliveries") {
				if (sixth === undefined) {
					await handleWebhookDeliveries(ctx, orgId, fourth);
					return;
				}
				if (seventh === "replay") {
					await handleWebhookDeliveryReplay(ctx, orgId, fourth, sixth);
					return;
				}
			}
		}
	}
	throw new V1HttpError(404, "not_found", "没有这个接口");
}

/**
 * 处理 `/api/v1` 请求；返回 false 表示不属于 v1，交回既有路由。
 * 所有错误在本函数内转换为统一 v1 错误形状，不向上抛出。
 */
export async function handleV1Request(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	runtime: V1Runtime,
): Promise<boolean> {
	if (!isV1Path(url.pathname)) return false;
	const requestId = resolveRequestId(req.headers);
	const span = runtime.telemetry.startSpan("http.v1", {
		"http.request.method": method,
		"http.route": url.pathname,
		requestId,
	});
	const startedAt = Date.now();
	let statusCode = 500;
	try {
		await route({
			req,
			res,
			url,
			method,
			runtime,
			requestId,
			segments: segmentsFor(url.pathname),
		});
		statusCode = res.statusCode;
		span.end(statusCode >= 500 ? "error" : "ok", {
			"http.response.status_code": statusCode,
		});
	} catch (error) {
		const v1 = asV1Error(error, requestId);
		statusCode = v1.status;
		if (v1.status >= 500) {
			runtime.telemetry.log("error", "v1 请求失败", {
				requestId,
				method,
				path: url.pathname,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		span.end("error", { "http.response.status_code": v1.status });
		if (!res.headersSent && !res.writableEnded) {
			sendV1Error(res, v1, requestId);
		}
	} finally {
		runtime.telemetry.recordHttp({
			method,
			route: url.pathname,
			status: statusCode,
			durationMs: Date.now() - startedAt,
		});
	}
	return true;
}
