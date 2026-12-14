import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { LATEST_SCHEMA_VERSION } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	InMemoryTelemetry,
	type V1Runtime,
	createV1Runtime,
	handleV1Request,
	startServer,
} from "../src/index.js";

const PASSWORD = "correct-horse-battery";
const SECRET = "v1-api-test-secret-0123456789abcdef";

interface App {
	readonly runtime: V1Runtime;
	readonly origin: string;
	readonly server: Server;
}

async function startApp(
	env: Readonly<Record<string, string | undefined>> = {},
): Promise<App> {
	const dataDir = mkdtempSync(join(import.meta.dirname, ".tmp-v1-api-"));
	const runtime = createV1Runtime({
		dataDir,
		tokenSecret: SECRET,
		env,
		version: "1.2.3",
		telemetry: new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null }),
	});
	const app: App = {
		runtime,
		origin: "",
		server: createServer((req, res) => {
			const url = new URL(
				req.url ?? "/",
				`http://${req.headers.host ?? "127.0.0.1"}`,
			);
			void handleV1Request(req, res, url, req.method ?? "GET", runtime);
		}),
	};
	await new Promise<void>((resolve) =>
		app.server.listen(0, "127.0.0.1", resolve),
	);
	const address = app.server.address();
	if (address === null || typeof address === "string") {
		throw new Error("测试服务没有监听端口");
	}
	const origin = `http://127.0.0.1:${address.port}`;
	onTestFinished(async () => {
		await new Promise<void>((resolve) => app.server.close(() => resolve()));
		await runtime.close();
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
	});
	return Object.assign(app, { origin });
}

function jsonInit(
	method: string,
	body?: unknown,
	headers: Record<string, string> = {},
): RequestInit {
	return {
		method,
		headers: {
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	};
}

interface TestClient {
	readonly app: App;
	get(path: string, headers?: Record<string, string>): Promise<Response>;
	post(
		path: string,
		body: unknown,
		headers?: Record<string, string>,
	): Promise<Response>;
	patch(
		path: string,
		body: unknown,
		headers?: Record<string, string>,
	): Promise<Response>;
	del(path: string, headers?: Record<string, string>): Promise<Response>;
}

function client(app: App): TestClient {
	return {
		app,
		get: (path, headers = {}) => fetch(`${app.origin}${path}`, { headers }),
		post: (path, body, headers = {}) =>
			fetch(`${app.origin}${path}`, jsonInit("POST", body, headers)),
		patch: (path, body, headers = {}) =>
			fetch(`${app.origin}${path}`, jsonInit("PATCH", body, headers)),
		del: (path, headers = {}) =>
			fetch(`${app.origin}${path}`, { method: "DELETE", headers }),
	};
}

async function bodyOf<T>(response: Response): Promise<T> {
	return (await response.json()) as T;
}

interface Registered {
	readonly token: string;
	readonly userId: string;
	readonly orgId: string;
}

async function register(
	api: TestClient,
	email: string,
	orgName = "Test Org",
): Promise<Registered> {
	const response = await api.post("/api/v1/auth/register", {
		email,
		password: PASSWORD,
		displayName: email.split("@")[0] ?? "User",
		orgName,
	});
	expect(response.status).toBe(201);
	const body = await bodyOf<{
		token: string;
		user: { id: string };
		orgs: { org: { id: string }; role: string }[];
	}>(response);
	return {
		token: body.token,
		userId: body.user.id,
		orgId: body.orgs[0]?.org.id ?? "",
	};
}

function bearer(token: string): Record<string, string> {
	return { Authorization: `Bearer ${token}` };
}

describe("探针与文档", () => {
	it("health 返回存活信息与 requestId", async () => {
		const api = client(await startApp());
		const response = await api.get("/api/v1/health");
		expect(response.status).toBe(200);
		expect(response.headers.get("x-request-id")).toBeTruthy();
		const body = await bodyOf<{
			status: string;
			service: string;
			version: string;
			uptimeSeconds: number;
		}>(response);
		expect(body.status).toBe("ok");
		expect(body.service).toBe("dramaticer");
		expect(body.version).toBe("1.2.3");
		expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
	});

	it("ready 逐项检查控制面、对象存储与数据目录", async () => {
		const api = client(await startApp());
		const response = await api.get("/api/v1/ready");
		expect(response.status).toBe(200);
		const body = await bodyOf<{
			status: string;
			checks: { name: string; ok: boolean }[];
		}>(response);
		expect(body.status).toBe("ready");
		expect(body.checks.map((check) => check.name)).toEqual([
			"control_plane",
			"object_store",
			"data_dir",
		]);
		expect(body.checks.every((check) => check.ok)).toBe(true);
	});

	it("openapi.json 是 3.1 文档且从 protocol schema 生成", async () => {
		const api = client(await startApp());
		const response = await api.get("/api/v1/openapi.json");
		expect(response.status).toBe(200);
		const doc = await bodyOf<{
			openapi: string;
			info: { version: string };
			paths: Record<string, unknown>;
			components: {
				schemas: Record<string, unknown>;
				securitySchemes: Record<string, { scheme: string }>;
			};
		}>(response);
		expect(doc.openapi).toBe("3.1.0");
		expect(doc.info.version).toBe("1.2.3");
		for (const path of [
			"/api/v1/health",
			"/api/v1/auth/register",
			"/api/v1/me",
			"/api/v1/orgs/{orgId}",
			"/api/v1/orgs/{orgId}/members",
			"/api/v1/orgs/{orgId}/members/{userId}",
			"/api/v1/orgs/{orgId}/stories",
			"/api/v1/orgs/{orgId}/stories/{storyId}",
			"/api/v1/orgs/{orgId}/stories/{storyId}/assets",
			"/api/v1/orgs/{orgId}/stories/{storyId}/assets/{assetId}",
			"/api/v1/orgs/{orgId}/usage",
			"/api/v1/orgs/{orgId}/storage-usage",
			"/api/v1/orgs/{orgId}/audit",
		]) {
			expect(doc.paths[path]).toBeDefined();
		}
		expect(doc.components.schemas.V1Error).toBeDefined();
		expect(doc.components.schemas.V1RegisterRequest).toBeDefined();
		expect(doc.components.securitySchemes.bearerAuth?.scheme).toBe("bearer");
	});

	it("metrics 输出 Prometheus 文本并累计请求", async () => {
		const api = client(await startApp());
		await api.get("/api/v1/health");
		const response = await api.get("/api/v1/metrics");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/plain");
		const text = await response.text();
		expect(text).toContain("# TYPE http_requests_total counter");
		expect(text).toContain('http_requests_total{method="GET"');
		expect(text).toContain('route="/api/v1/health"');
	});
});

describe("认证", () => {
	it("注册返回令牌与 owner 组织，且不泄露密码哈希", async () => {
		const api = client(await startApp());
		const response = await api.post("/api/v1/auth/register", {
			email: "owner@example.com",
			password: PASSWORD,
			displayName: "Owner",
			orgName: "Acme",
		});
		expect(response.status).toBe(201);
		const text = await response.text();
		expect(text).not.toContain("passwordHash");
		expect(text).not.toContain(PASSWORD);
		const body = JSON.parse(text) as {
			token: string;
			expiresAt: string;
			user: { email: string; status: string };
			orgs: { role: string; org: { slug: string } }[];
		};
		expect(body.user).toMatchObject({
			email: "owner@example.com",
			status: "active",
		});
		expect(body.orgs[0]?.role).toBe("owner");
		expect(body.orgs[0]?.org.slug).toBe("acme");
		expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
	});

	it("重复邮箱 409、非法请求体 400、错误密码 401", async () => {
		const api = client(await startApp());
		await register(api, "owner@example.com");

		const duplicate = await api.post("/api/v1/auth/register", {
			email: "owner@example.com",
			password: PASSWORD,
			displayName: "Owner",
		});
		expect(duplicate.status).toBe(409);
		expect(await bodyOf<{ error: { code: string } }>(duplicate)).toMatchObject({
			error: { code: "conflict" },
		});

		const invalid = await api.post("/api/v1/auth/register", {
			email: "not-an-email",
			password: "short",
			displayName: "X",
		});
		expect(invalid.status).toBe(400);
		const invalidBody = await bodyOf<{
			error: { code: string; details: { issues: unknown[] } };
		}>(invalid);
		expect(invalidBody.error.code).toBe("bad_request");
		expect(invalidBody.error.details.issues.length).toBeGreaterThan(1);

		const wrong = await api.post("/api/v1/auth/login", {
			email: "owner@example.com",
			password: "not-the-password",
		});
		expect(wrong.status).toBe(401);
		expect(await bodyOf<{ error: { message: string } }>(wrong)).toMatchObject({
			error: { message: "邮箱或密码不正确" },
		});
	});

	it("登录成功返回组织列表；me 需要 Bearer", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const login = await api.post("/api/v1/auth/login", {
			email: "owner@example.com",
			password: PASSWORD,
		});
		expect(login.status).toBe(200);
		const loginBody = await bodyOf<{
			token: string;
			orgs: { org: { id: string }; role: string }[];
		}>(login);
		expect(loginBody.orgs[0]?.org.id).toBe(owner.orgId);

		const unauthenticated = await api.get("/api/v1/me");
		expect(unauthenticated.status).toBe(401);
		const error = await bodyOf<{
			error: { code: string; requestId: string; retryable: boolean };
		}>(unauthenticated);
		expect(error.error.code).toBe("unauthorized");
		expect(error.error.requestId).toBeTruthy();
		expect(error.error.retryable).toBe(false);

		const me = await api.get("/api/v1/me", bearer(owner.token));
		expect(me.status).toBe(200);
		expect(await bodyOf<{ user: { email: string } }>(me)).toMatchObject({
			user: { email: "owner@example.com" },
		});
	});

	it("关闭自助注册后返回 403", async () => {
		const api = client(
			await startApp({ DRAMATICER_ALLOW_REGISTRATION: "false" }),
		);
		const response = await api.post("/api/v1/auth/register", {
			email: "owner@example.com",
			password: PASSWORD,
			displayName: "Owner",
		});
		expect(response.status).toBe(403);
		expect(await bodyOf<{ error: { code: string } }>(response)).toMatchObject({
			error: { code: "forbidden" },
		});
	});
});

describe("组织与 ETag/CAS", () => {
	it("GET 返回 ETag；PATCH 缺 If-Match 428、不匹配 412、匹配成功", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const path = `/api/v1/orgs/${owner.orgId}`;

		const read = await api.get(path, bearer(owner.token));
		expect(read.status).toBe(200);
		const etag = read.headers.get("etag");
		expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
		const org = await bodyOf<{ name: string }>(read);

		const missing = await api.patch(
			path,
			{ name: "No Precondition" },
			bearer(owner.token),
		);
		expect(missing.status).toBe(428);
		expect(
			await bodyOf<{
				error: { code: string; details: { currentEtag: string } };
			}>(missing),
		).toMatchObject({
			error: { code: "precondition_failed", details: { currentEtag: etag } },
		});

		const stale = await api.patch(
			path,
			{ name: "Stale" },
			{ ...bearer(owner.token), "If-Match": '"stale"' },
		);
		expect(stale.status).toBe(412);

		const updated = await api.patch(
			path,
			{ name: "Renamed", planId: "pro" },
			{ ...bearer(owner.token), "If-Match": etag ?? "" },
		);
		expect(updated.status).toBe(200);
		const updatedBody = await bodyOf<{ name: string; planId: string }>(updated);
		expect(updatedBody).toMatchObject({ name: "Renamed", planId: "pro" });
		expect(updated.headers.get("etag")).not.toBe(etag);
		expect(org.name).toBe("Test Org");
	});

	it("租户状态只对 ready 租户返回，schemaVersion 与核心一致", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const response = await api.get(
			`/api/v1/orgs/${owner.orgId}/tenant`,
			bearer(owner.token),
		);
		expect(response.status).toBe(200);
		expect(await bodyOf<Record<string, unknown>>(response)).toMatchObject({
			orgId: owner.orgId,
			status: "ready",
			region: "local",
			schemaVersion: LATEST_SCHEMA_VERSION,
		});
	});
});

describe("成员与默认拒绝", () => {
	it("owner 添加成员后分页列出；viewer 不能读审计", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const guest = await register(api, "guest@example.com", "Guest Org");

		const added = await api.post(
			`/api/v1/orgs/${owner.orgId}/members`,
			{ email: "guest@example.com", role: "viewer" },
			bearer(owner.token),
		);
		expect(added.status).toBe(201);
		expect(await bodyOf<{ role: string }>(added)).toMatchObject({
			role: "viewer",
		});

		const first = await api.get(
			`/api/v1/orgs/${owner.orgId}/members?limit=1`,
			bearer(owner.token),
		);
		expect(first.status).toBe(200);
		const page = await bodyOf<{
			items: { userId: string; role: string }[];
			nextCursor: string | null;
		}>(first);
		expect(page.items).toHaveLength(1);
		expect(page.nextCursor).toBeTruthy();

		const second = await api.get(
			`/api/v1/orgs/${owner.orgId}/members?limit=1&cursor=${page.nextCursor ?? ""}`,
			bearer(owner.token),
		);
		const page2 = await bodyOf<{
			items: { userId: string; role: string }[];
			nextCursor: string | null;
		}>(second);
		expect(page2.items).toHaveLength(1);
		const roles = [...page.items, ...page2.items].map((item) => item.role);
		expect(roles.sort()).toEqual(["owner", "viewer"]);

		const denied = await api.get(
			`/api/v1/orgs/${owner.orgId}/audit`,
			bearer(guest.token),
		);
		expect(denied.status).toBe(403);
		expect(await bodyOf<{ error: { code: string } }>(denied)).toMatchObject({
			error: { code: "forbidden" },
		});

		const selfJoin = await api.post(
			`/api/v1/orgs/${owner.orgId}/members`,
			{ email: "guest@example.com", role: "viewer" },
			bearer(guest.token),
		);
		expect(selfJoin.status).toBe(403);
	});
});

describe("成员角色与移除", () => {
	it("owner 改角色并移除成员，审计记录 member.role_change / member.remove", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const member = await register(api, "member@example.com", "Member Org");
		await api.post(
			`/api/v1/orgs/${owner.orgId}/members`,
			{ email: "member@example.com", role: "viewer" },
			bearer(owner.token),
		);
		const path = `/api/v1/orgs/${owner.orgId}/members/${member.userId}`;

		const updated = await api.patch(
			path,
			{ role: "editor" },
			bearer(owner.token),
		);
		expect(updated.status).toBe(200);
		expect(
			await bodyOf<{ userId: string; role: string }>(updated),
		).toMatchObject({ userId: member.userId, role: "editor" });

		const forbidden = await api.patch(
			path,
			{ role: "viewer" },
			bearer(member.token),
		);
		expect(forbidden.status).toBe(403);

		const removed = await api.del(path, bearer(owner.token));
		expect(removed.status).toBe(204);
		expect(await removed.text()).toBe("");
		expect(removed.headers.get("x-request-id")).toBeTruthy();

		const list = await api.get(
			`/api/v1/orgs/${owner.orgId}/members`,
			bearer(owner.token),
		);
		const page = await bodyOf<{ items: { userId: string }[] }>(list);
		expect(page.items.map((item) => item.userId)).toEqual([owner.userId]);

		const audit = await api.get(
			`/api/v1/orgs/${owner.orgId}/audit`,
			bearer(owner.token),
		);
		const actions = (
			await bodyOf<{ items: { action: string }[] }>(audit)
		).items.map((event) => event.action);
		expect(actions).toContain("member.role_change");
		expect(actions).toContain("member.remove");
	});

	it("非成员 404、admin 不能动 owner 或授予 owner、最后一个 owner 409", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const admin = await register(api, "admin@example.com", "Admin Org");
		await api.post(
			`/api/v1/orgs/${owner.orgId}/members`,
			{ email: "admin@example.com", role: "admin" },
			bearer(owner.token),
		);
		const ownerPath = `/api/v1/orgs/${owner.orgId}/members/${owner.userId}`;
		const adminPath = `/api/v1/orgs/${owner.orgId}/members/${admin.userId}`;

		const missing = await api.patch(
			`/api/v1/orgs/${owner.orgId}/members/ghost`,
			{ role: "viewer" },
			bearer(owner.token),
		);
		expect(missing.status).toBe(404);

		const invalidRole = await api.patch(
			adminPath,
			{ role: "superuser" },
			bearer(owner.token),
		);
		expect(invalidRole.status).toBe(400);

		const grantOwner = await api.patch(
			adminPath,
			{ role: "owner" },
			bearer(admin.token),
		);
		expect(grantOwner.status).toBe(403);

		const touchOwner = await api.patch(
			ownerPath,
			{ role: "admin" },
			bearer(admin.token),
		);
		expect(touchOwner.status).toBe(403);

		const removeOwner = await api.del(ownerPath, bearer(admin.token));
		expect(removeOwner.status).toBe(403);

		const demoteLastOwner = await api.patch(
			ownerPath,
			{ role: "admin" },
			bearer(owner.token),
		);
		expect(demoteLastOwner.status).toBe(409);

		const removeLastOwner = await api.del(ownerPath, bearer(owner.token));
		expect(removeLastOwner.status).toBe(409);

		const promote = await api.patch(
			adminPath,
			{ role: "owner" },
			bearer(owner.token),
		);
		expect(promote.status).toBe(200);
		const demoteSelf = await api.patch(
			ownerPath,
			{ role: "admin" },
			bearer(owner.token),
		);
		expect(demoteSelf.status).toBe(200);
	});
});

describe("租户故事数据面", () => {
	it("创建、分页、ETag 重命名、归档并写故事审计", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const storiesPath = `/api/v1/orgs/${owner.orgId}/stories`;

		const created = await api.post(
			storiesPath,
			{ title: "First Story" },
			bearer(owner.token),
		);
		expect(created.status).toBe(201);
		const story = await bodyOf<{
			id: string;
			title: string;
			createdAt: string;
		}>(created);
		expect(story.title).toBe("First Story");
		expect(created.headers.get("etag")).toBeTruthy();
		expect(created.headers.get("location")).toBe(`${storiesPath}/${story.id}`);

		const second = await api.post(
			storiesPath,
			{ title: "Second Story" },
			bearer(owner.token),
		);
		expect(second.status).toBe(201);

		const firstPage = await api.get(
			`${storiesPath}?limit=1`,
			bearer(owner.token),
		);
		const page = await bodyOf<{
			items: { id: string; title: string }[];
			nextCursor: string | null;
		}>(firstPage);
		expect(page.items).toHaveLength(1);
		expect(page.nextCursor).toBeTruthy();
		const secondPage = await api.get(
			`${storiesPath}?limit=1&cursor=${page.nextCursor ?? ""}`,
			bearer(owner.token),
		);
		const page2 = await bodyOf<{
			items: { id: string }[];
			nextCursor: string | null;
		}>(secondPage);
		expect(page2.items).toHaveLength(1);
		expect(
			new Set([...page.items, ...page2.items].map((item) => item.id)).size,
		).toBe(2);

		const itemPath = `${storiesPath}/${story.id}`;
		const read = await api.get(itemPath, bearer(owner.token));
		expect(read.status).toBe(200);
		const etag = read.headers.get("etag") ?? "";

		const missingIfMatch = await api.patch(
			itemPath,
			{ title: "Renamed" },
			bearer(owner.token),
		);
		expect(missingIfMatch.status).toBe(428);

		const stale = await api.patch(
			itemPath,
			{ title: "Renamed" },
			{ ...bearer(owner.token), "If-Match": '"stale"' },
		);
		expect(stale.status).toBe(412);

		const renamed = await api.patch(
			itemPath,
			{ title: "Renamed" },
			{ ...bearer(owner.token), "If-Match": etag },
		);
		expect(renamed.status).toBe(200);
		expect(await bodyOf<{ title: string }>(renamed)).toMatchObject({
			title: "Renamed",
		});
		expect(renamed.headers.get("etag")).not.toBe(etag);

		const archived = await api.del(itemPath, bearer(owner.token));
		expect(archived.status).toBe(204);
		expect((await api.get(itemPath, bearer(owner.token))).status).toBe(404);

		const audit = await api.get(`${itemPath}/audit`, bearer(owner.token));
		expect(audit.status).toBe(200);
		const auditText = await audit.text();
		expect(auditText).not.toContain(PASSWORD);
		const auditPage = JSON.parse(auditText) as {
			items: {
				action: string;
				actor: string;
				beforeHash: string | null;
				afterHash: string | null;
			}[];
		};
		expect(auditPage.items.map((event) => event.action).sort()).toEqual([
			"story.archive",
			"story.create",
			"story.update",
		]);
		expect(auditPage.items.every((event) => event.actor === owner.userId)).toBe(
			true,
		);
		const update = auditPage.items.find(
			(event) => event.action === "story.update",
		);
		expect(update?.beforeHash).toBeTruthy();
		expect(update?.afterHash).toBeTruthy();
		expect(update?.beforeHash).not.toBe(update?.afterHash);
	});

	it("viewer 只读、跨组织不可见", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const viewer = await register(api, "viewer@example.com", "Viewer Org");
		const outsider = await register(api, "outsider@example.com", "Other Org");
		const storiesPath = `/api/v1/orgs/${owner.orgId}/stories`;
		await api.post(
			`/api/v1/orgs/${owner.orgId}/members`,
			{ email: "viewer@example.com", role: "viewer" },
			bearer(owner.token),
		);
		await api.post(storiesPath, { title: "Visible" }, bearer(owner.token));

		const list = await api.get(storiesPath, bearer(viewer.token));
		expect(list.status).toBe(200);
		expect(await bodyOf<{ items: { title: string }[] }>(list)).toMatchObject({
			items: [{ title: "Visible" }],
		});

		const write = await api.post(
			storiesPath,
			{ title: "Nope" },
			bearer(viewer.token),
		);
		expect(write.status).toBe(403);

		const foreign = await api.get(storiesPath, bearer(outsider.token));
		expect(foreign.status).toBe(403);
	});
	it("上传对象去重、下载内容并记录审计", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const storiesPath = `/api/v1/orgs/${owner.orgId}/stories`;
		const created = await api.post(
			storiesPath,
			{ title: "Assets" },
			bearer(owner.token),
		);
		const story = await bodyOf<{ id: string }>(created);
		const assetsPath = `${storiesPath}/${story.id}/assets`;
		const bytes = Buffer.from("fake-png-bytes", "utf8");

		const upload = await fetch(`${api.app.origin}${assetsPath}`, {
			method: "POST",
			headers: {
				...bearer(owner.token),
				"Content-Type": "image/png",
			},
			body: bytes,
		});
		expect(upload.status).toBe(201);
		const asset = await bodyOf<{
			id: string;
			sha256: string;
			sizeBytes: number;
			mime: string;
		}>(upload);
		expect(asset).toMatchObject({
			sha256: createHash("sha256").update(bytes).digest("hex"),
			sizeBytes: bytes.length,
			mime: "image/png",
		});

		const replay = await fetch(`${api.app.origin}${assetsPath}`, {
			method: "POST",
			headers: {
				...bearer(owner.token),
				"Content-Type": "image/png",
			},
			body: bytes,
		});
		expect(replay.status).toBe(201);
		expect(await bodyOf<{ id: string }>(replay)).toMatchObject({
			id: asset.id,
		});

		const list = await api.get(assetsPath, bearer(owner.token));
		expect(list.status).toBe(200);
		const page = await bodyOf<{
			items: { id: string; sha256: string }[];
			nextCursor: string | null;
		}>(list);
		expect(
			page.items.map((item) => ({ id: item.id, sha256: item.sha256 })),
		).toEqual([{ id: asset.id, sha256: asset.sha256 }]);
		expect(page.nextCursor).toBeNull();

		const storageUsage = await api.get(
			`/api/v1/orgs/${owner.orgId}/storage-usage`,
			bearer(owner.token),
		);
		expect(storageUsage.status).toBe(200);
		expect(await bodyOf(storageUsage)).toEqual({
			bytes: bytes.length,
			objects: 1,
			limitBytes: 0,
		});

		const download = await api.get(
			`${assetsPath}/${asset.id}`,
			bearer(owner.token),
		);
		expect(download.status).toBe(200);
		expect(download.headers.get("content-type")).toBe("image/png");
		expect(download.headers.get("content-disposition")).toContain("attachment");
		expect(download.headers.get("x-content-type-options")).toBe("nosniff");
		expect(
			Buffer.compare(Buffer.from(await download.arrayBuffer()), bytes),
		).toBe(0);

		const unsafe = await fetch(`${api.app.origin}${assetsPath}`, {
			method: "POST",
			headers: {
				...bearer(owner.token),
				"Content-Type": "text/html",
			},
			body: "<script>alert(1)</script>",
		});
		expect(unsafe.status).toBe(400);

		const empty = await fetch(`${api.app.origin}${assetsPath}`, {
			method: "POST",
			headers: {
				...bearer(owner.token),
				"Content-Type": "image/png",
			},
		});
		expect(empty.status).toBe(400);

		const audit = await api.get(
			`${storiesPath}/${story.id}/audit`,
			bearer(owner.token),
		);
		const actions = (
			await bodyOf<{ items: { action: string }[] }>(audit)
		).items.map((event) => event.action);
		expect(actions).toContain("story.asset_add");
	});

	it("存储配额超限返回 409，用量接口报告真实字节", async () => {
		const api = client(
			await startApp({ DRAMATICER_TENANT_STORAGE_BYTES: "10" }),
		);
		const owner = await register(api, "quota@example.com");
		const storiesPath = `/api/v1/orgs/${owner.orgId}/stories`;
		const story = await bodyOf<{ id: string }>(
			await api.post(storiesPath, { title: "Quota" }, bearer(owner.token)),
		);
		const assetsPath = `${storiesPath}/${story.id}/assets`;
		const upload = (body: Buffer) =>
			fetch(`${api.app.origin}${assetsPath}`, {
				method: "POST",
				headers: {
					...bearer(owner.token),
					"Content-Type": "image/png",
				},
				body: body as unknown as BodyInit,
			});

		expect((await upload(Buffer.alloc(11))).status).toBe(409);
		expect((await upload(Buffer.alloc(10))).status).toBe(201);
		const over = await upload(Buffer.alloc(1));
		expect(over.status).toBe(409);
		expect(await bodyOf<{ error: { code: string } }>(over)).toMatchObject({
			error: { code: "quota_exceeded" },
		});

		const usage = await api.get(
			`/api/v1/orgs/${owner.orgId}/storage-usage`,
			bearer(owner.token),
		);
		expect(await bodyOf(usage)).toEqual({
			bytes: 10,
			objects: 1,
			limitBytes: 10,
		});
	});
});

describe("用量幂等、游标与审计", () => {
	async function setup(): Promise<{
		api: TestClient;
		owner: Registered;
		usagePath: string;
	}> {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		return {
			api,
			owner,
			usagePath: `/api/v1/orgs/${owner.orgId}/usage`,
		};
	}

	const usageBody = {
		role: "writer",
		provider: "openai",
		model: "gpt-5",
		inputTokens: 10,
		outputTokens: 20,
		costMicros: 5,
	};

	it("POST 必须带 Idempotency-Key，重放返回同一事件，冲突返回 409", async () => {
		const { api, owner, usagePath } = await setup();
		const missing = await api.post(usagePath, usageBody, bearer(owner.token));
		expect(missing.status).toBe(400);

		const created = await api.post(usagePath, usageBody, {
			...bearer(owner.token),
			"Idempotency-Key": "usage-1",
		});
		expect(created.status).toBe(201);
		const event = await bodyOf<{ id: string; cachedTokens: number }>(created);
		expect(event.cachedTokens).toBe(0);

		const replay = await api.post(usagePath, usageBody, {
			...bearer(owner.token),
			"Idempotency-Key": "usage-1",
		});
		expect(replay.status).toBe(201);
		expect(replay.headers.get("idempotency-replayed")).toBe("true");
		expect(await bodyOf<{ id: string }>(replay)).toMatchObject({
			id: event.id,
		});

		const conflict = await api.post(
			usagePath,
			{ ...usageBody, outputTokens: 999 },
			{ ...bearer(owner.token), "Idempotency-Key": "usage-1" },
		);
		expect(conflict.status).toBe(409);
		expect(await bodyOf<{ error: { code: string } }>(conflict)).toMatchObject({
			error: { code: "idempotency_conflict" },
		});

		const invalidKey = await api.post(usagePath, usageBody, {
			...bearer(owner.token),
			"Idempotency-Key": "bad key!",
		});
		expect(invalidKey.status).toBe(400);

		const list = await api.get(usagePath, bearer(owner.token));
		const page = await bodyOf<{ items: { id: string }[]; nextCursor: null }>(
			list,
		);
		expect(page.items.map((item) => item.id)).toEqual([event.id]);
		expect(page.nextCursor).toBeNull();
	});

	it("同毫秒多条事件也能用游标完整翻页", async () => {
		const { api, owner, usagePath } = await setup();
		for (let index = 0; index < 3; index += 1) {
			const response = await api.post(
				usagePath,
				{ ...usageBody, model: `model-${index}` },
				{ ...bearer(owner.token), "Idempotency-Key": `usage-${index}` },
			);
			expect(response.status).toBe(201);
		}
		const seen: string[] = [];
		let cursor: string | null = null;
		for (let round = 0; round < 5; round += 1) {
			const query: string =
				cursor === null
					? "?limit=1"
					: `?limit=1&cursor=${encodeURIComponent(cursor)}`;
			const response = await api.get(
				`${usagePath}${query}`,
				bearer(owner.token),
			);
			expect(response.status).toBe(200);
			const page = await bodyOf<{
				items: { model: string }[];
				nextCursor: string | null;
			}>(response);
			seen.push(...page.items.map((item) => item.model));
			cursor = page.nextCursor;
			if (cursor === null) break;
		}
		expect(seen.sort()).toEqual(["model-0", "model-1", "model-2"]);
	});

	it("审计记录 org.update 与 usage.record，且不含详情字段", async () => {
		const { api, owner, usagePath } = await setup();
		const read = await api.get(
			`/api/v1/orgs/${owner.orgId}`,
			bearer(owner.token),
		);
		const etag = read.headers.get("etag") ?? "";
		await api.patch(
			`/api/v1/orgs/${owner.orgId}`,
			{ name: "Audited" },
			{ ...bearer(owner.token), "If-Match": etag },
		);
		await api.post(usagePath, usageBody, {
			...bearer(owner.token),
			"Idempotency-Key": "audit-1",
		});

		const response = await api.get(
			`/api/v1/orgs/${owner.orgId}/audit`,
			bearer(owner.token),
		);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).not.toContain(PASSWORD);
		const page = JSON.parse(text) as {
			items: { action: string; actorType: string; requestId: string | null }[];
		};
		const actions = page.items.map((event) => event.action);
		expect(actions).toContain("org.update");
		expect(actions).toContain("usage.record");
		expect(page.items.every((event) => event.actorType === "user")).toBe(true);
	});
});

describe("统一错误与边界", () => {
	it("未知路径 404、非法游标 400、非法 limit 400、方法不支持 405", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");

		const notFound = await api.get("/api/v1/nope", bearer(owner.token));
		expect(notFound.status).toBe(404);
		expect(await bodyOf<{ error: { code: string } }>(notFound)).toMatchObject({
			error: { code: "not_found" },
		});

		const badCursor = await api.get(
			`/api/v1/orgs/${owner.orgId}/usage?cursor=%%%`,
			bearer(owner.token),
		);
		expect(badCursor.status).toBe(400);

		const badLimit = await api.get(
			`/api/v1/orgs/${owner.orgId}/usage?limit=9999`,
			bearer(owner.token),
		);
		expect(badLimit.status).toBe(400);

		const method = await fetch(`${api.app.origin}/api/v1/health`, {
			method: "DELETE",
		});
		expect(method.status).toBe(405);
	});

	it("回显合法 X-Request-Id，忽略非法值并生成新 ID", async () => {
		const api = client(await startApp());
		const echoed = await api.get("/api/v1/health", {
			"X-Request-Id": "client-request-123",
		});
		expect(echoed.headers.get("x-request-id")).toBe("client-request-123");

		const replaced = await api.get("/api/v1/health", {
			"X-Request-Id": "bad id",
		});
		const generated = replaced.headers.get("x-request-id");
		expect(generated).toBeTruthy();
		expect(generated).not.toBe("bad id");
	});

	it("跨组织访问被拒绝", async () => {
		const api = client(await startApp());
		const owner = await register(api, "owner@example.com");
		const other = await register(api, "other@example.com", "Other");
		const response = await api.get(
			`/api/v1/orgs/${owner.orgId}/members`,
			bearer(other.token),
		);
		expect(response.status).toBe(403);
	});
});

describe("宿主集成", () => {
	it("/api/v1 绕过旧版密码会话门禁用 Bearer 自鉴权", async () => {
		const dir = mkdtempSync(join(import.meta.dirname, ".tmp-v1-host-"));
		const dataDir = join(dir, "v1");
		const runtime = createV1Runtime({
			dataDir,
			tokenSecret: SECRET,
			telemetry: new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null }),
		});
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: "legacy-password",
			v1Runtime: runtime,
			log: () => {},
		});
		onTestFinished(async () => {
			await running.close();
			await runtime.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});

		const health = await fetch(`${running.origin}/api/v1/health`);
		expect(health.status).toBe(200);
		expect(await bodyOf<{ status: string }>(health)).toMatchObject({
			status: "ok",
		});

		const legacy = await fetch(`${running.origin}/api/stories`);
		expect(legacy.status).toBe(401);
		expect(await bodyOf<{ error: { code: string } }>(legacy)).toMatchObject({
			error: { code: "unauthorized" },
		});

		const login = await fetch(`${running.origin}/api/v1/auth/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: "nobody@example.com", password: PASSWORD }),
		});
		expect(login.status).toBe(401);
		expect(await bodyOf<{ error: { code: string } }>(login)).toMatchObject({
			error: { code: "unauthorized" },
		});
	});
});
