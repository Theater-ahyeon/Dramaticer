import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type {
	ApiErrorResponse,
	SandboxFloorsView,
	SandboxLoreView,
	SandboxStorageSnapshotView,
	StoryPath,
	StoryRenderView,
	StorySandboxHostBootstrapView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	MAX_SANDBOX_ASSET_BYTES,
	ensureSandboxAsset,
} from "../src/sandbox-assets.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-sandbox-assets-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startAuthServer(): Promise<{
	readonly running: RunningServer;
	readonly mediaDir: string;
	readonly dir: string;
}> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: "test-password-123",
		log: () => {},
	});
	onTestFinished(() => running.close());
	return { running, mediaDir, dir };
}

async function loginCookie(origin: string): Promise<string> {
	const res = await fetch(`${origin}/api/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ password: "test-password-123" }),
	});
	if (!res.ok) {
		throw new Error(`登录失败: ${res.status}`);
	}
	const cookie = res.headers.get("set-cookie");
	if (!cookie) throw new Error("缺少 session cookie");
	return cookie.split(";")[0] ?? "";
}

function authRequest(
	origin: string,
	cookie: string,
	path: string,
	init: RequestInit = {},
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		...init,
		headers: {
			"Content-Type": "application/json",
			Cookie: cookie,
			...init.headers,
		},
	});
}

function stCardWithLargeScript() {
	const bigPad = "/* pad */".repeat(3_000); // > 20 KB，触发楼层脚本外置
	return {
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: "卡面宿主测试",
			first_mes: "<stat>HP: 100</stat>\n故事开场。",
			character_book: {
				entries: [
					{
						id: 1,
						keys: ["灵泉"],
						content: "泉水可以恢复体力。",
						enabled: true,
					},
				],
			},
			extensions: {
				regex_scripts: [
					{
						id: "stat-regex",
						scriptName: "状态条",
						findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
						replaceString: '<div class="statusbar">$1</div>',
						trimStrings: [],
						placement: [2],
						disabled: false,
						markdownOnly: true,
						promptOnly: false,
						runOnEdit: false,
					},
				],
				tavern_helper: {
					scripts: [
						{
							id: "helper-v2",
							name: "助手脚本",
							enabled: true,
							type: "script",
							info: "",
							button: {},
							data: {},
							content: `${bigPad}\nwindow.__CARD_HOST_BOOT = true;`,
						},
					],
				},
			},
		},
	};
}

describe("Card-UI v2 静态资产、存储配额、头节点 CAS 与世界书副本", () => {
	it("/sandbox-assets/<bootNonce>/<sha256> 绕过 Cookie 鉴权、拒绝错误 nonce、防越界符号链接，并严格限制 CORS 范围", async () => {
		const { running, mediaDir, dir } = await startAuthServer();
		const cookie = await loginCookie(running.origin);

		// 未登录访问普通 API 必须返回 401 且不暴露通配 CORS
		const unauthApi = await fetch(`${running.origin}/api/stories`);
		expect(unauthApi.status).toBe(401);
		expect(unauthApi.headers.get("access-control-allow-origin")).toBeNull();

		// 导入卡并获取 host bootstrap（拿到 bootNonce 与 vendorAssetUrls）
		expect(
			(
				await authRequest(running.origin, cookie, "/api/stories", {
					method: "POST",
					body: JSON.stringify({ id: "s-assets", title: "资产测试" }),
				})
			).status,
		).toBe(201);
		expect(
			(
				await authRequest(
					running.origin,
					cookie,
					"/api/stories/s-assets/import",
					{
						method: "POST",
						body: JSON.stringify({
							card: {
								format: "json",
								data: JSON.stringify(stCardWithLargeScript()),
							},
						}),
					},
				)
			).status,
		).toBe(200);
		expect(
			(
				await authRequest(
					running.origin,
					cookie,
					"/api/stories/s-assets/plugins",
					{
						method: "PUT",
						body: JSON.stringify({
							switches: { "compat.st-card-sandbox": true },
						}),
					},
				)
			).status,
		).toBe(200);

		const hostRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-assets/sandbox/host",
		);
		expect(hostRes.status).toBe(200);
		const hostView = (await hostRes.json()) as StorySandboxHostBootstrapView;
		expect(hostView.enabled).toBe(true);
		expect(hostView.bootNonce).toMatch(/^[a-f0-9]{32}$/);
		const vendorAssetUrls = hostView.vendorAssetUrls;
		if (vendorAssetUrls === null) {
			throw new Error("sandbox host 未返回静态资产地址");
		}

		// 无 Cookie 访问 vendor js/css，不发生 30x 跳转，带 immutable 与严格 CORS
		const vendorGet = await fetch(
			`${running.origin}${vendorAssetUrls.jqueryJs}`,
			{ redirect: "manual" },
		);
		expect(vendorGet.status).toBe(200);
		expect(vendorGet.headers.get("access-control-allow-origin")).toBe("*");
		expect(vendorGet.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(vendorGet.headers.get("x-content-type-options")).toBe("nosniff");
		expect(vendorGet.headers.get("content-type")).toContain("text/javascript");
		expect(await vendorGet.text()).toContain("jQuery");

		const vendorHead = await fetch(
			`${running.origin}${vendorAssetUrls.toastrCss}`,
			{ method: "HEAD", redirect: "manual" },
		);
		expect(vendorHead.status).toBe(200);
		expect(vendorHead.headers.get("content-type")).toContain("text/css");

		// Phase 2 离线扩展运行时均经 /sandbox-assets/<bootNonce>/ 提供
		for (const key of [
			"piniaJs",
			"vueRouterJs",
			"showdownJs",
			"markedJs",
			"tailwindJs",
			"faCss",
		] as const) {
			const assetUrl = vendorAssetUrls[key];
			expect(assetUrl).toBeTruthy();
			const res = await fetch(`${running.origin}${assetUrl}`, {
				method: "HEAD",
				redirect: "manual",
			});
			expect(res.status).toBe(200);
			expect(res.headers.get("cache-control")).toBe(
				"public, max-age=31536000, immutable",
			);
			expect(res.headers.get("content-type")).toContain(
				key.endsWith("Css") ? "text/css" : "text/javascript",
			);
		}

		// 错误 bootNonce 一律 404
		const badNonceUrl = vendorAssetUrls.jqueryJs.replace(
			hostView.bootNonce,
			"f".repeat(hostView.bootNonce.length),
		);
		expect((await fetch(`${running.origin}${badNonceUrl}`)).status).toBe(404);

		// 超过 16 MiB 单文件限制直接拒绝
		await expect(
			ensureSandboxAsset(
				mediaDir,
				hostView.bootNonce,
				Buffer.alloc(MAX_SANDBOX_ASSET_BYTES + 1, 0x61),
				"js",
			),
		).rejects.toThrow(/16777216/);

		// 符号链接越界读取返回 404
		const outside = join(dir, "secret.txt");
		writeFileSync(outside, "top-secret");
		const fakeSha = "a".repeat(64);
		const symlinkDir = join(mediaDir, "sandbox-assets", fakeSha.slice(0, 2));
		mkdirSync(symlinkDir, { recursive: true });
		try {
			symlinkSync(outside, join(symlinkDir, `${fakeSha}.js`));
			const symRes = await fetch(
				`${running.origin}/sandbox-assets/${hostView.bootNonce}/${fakeSha}.js`,
			);
			expect(symRes.status).toBe(404);
		} catch (error) {
			// Windows 无管理员权限创建 symlink 时跳过符号链接断言。
			if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
		}

		// 大于 16 KB 的楼层脚本会被外置为 /sandbox-assets/ URL
		const pathView = (await (
			await authRequest(running.origin, cookie, "/api/stories/s-assets/path")
		).json()) as StoryPath;
		const headId = pathView.headNodeId;
		if (!headId) throw new Error("缺少 headNodeId");
		const renderView = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-assets/render",
				{
					method: "POST",
					body: JSON.stringify({ nodeIds: [headId] }),
				},
			)
		).json()) as StoryRenderView;
		expect(renderView.floors[0]?.script).toBeNull();
		expect(
			(renderView.floors[0]?.externalAssets ?? []).length,
		).toBeGreaterThanOrEqual(1);
		const extUrl = renderView.floors[0]?.externalAssets?.[0]?.url ?? "";
		expect(extUrl).toMatch(/^\/sandbox-assets\/[a-f0-9]+\/[a-f0-9]{64}\.js$/);
		const extBody = await (await fetch(`${running.origin}${extUrl}`)).text();
		expect(extBody).toContain("__CARD_HOST_BOOT");
	});

	it("sandbox_storage 支持 CRUD、2 MB 配额硬拒绝、停用 retain 与显式 purge", async () => {
		const { running } = await startAuthServer();
		const cookie = await loginCookie(running.origin);
		await authRequest(running.origin, cookie, "/api/stories", {
			method: "POST",
			body: JSON.stringify({ id: "s-store", title: "存储测试" }),
		});

		const setRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-store/sandbox/storage",
			{
				method: "POST",
				body: JSON.stringify({
					scope: "local",
					op: "set",
					key: "theme",
					value: "ink",
				}),
			},
		);
		expect(setRes.status).toBe(200);
		const view = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-store/sandbox/storage",
			)
		).json()) as SandboxStorageSnapshotView;
		expect(view.local.theme).toBe("ink");
		expect(view.usedBytes).toBeGreaterThan(0);

		// 停用 compat.st-card-sandbox 必须 retain 存储记录
		await authRequest(running.origin, cookie, "/api/stories/s-store/plugins", {
			method: "PUT",
			body: JSON.stringify({ switches: { "compat.st-card-sandbox": false } }),
		});
		const afterDisable = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-store/sandbox/storage",
			)
		).json()) as SandboxStorageSnapshotView;
		expect(afterDisable.local.theme).toBe("ink");

		// 超过 2 MB 故事配额直接返回 400
		const huge = "x".repeat(2 * 1024 * 1024 + 64);
		const overRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-store/sandbox/storage",
			{
				method: "POST",
				body: JSON.stringify({
					scope: "local",
					op: "set",
					key: "huge",
					value: huge,
				}),
			},
		);
		expect(overRes.status).toBe(400);

		// 显式 purge 清空故事全部存储
		const purgeRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-store/sandbox/storage",
			{
				method: "POST",
				body: JSON.stringify({ op: "purge", confirm: true }),
			},
		);
		expect(purgeRes.status).toBe(200);
		const purged = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-store/sandbox/storage",
			)
		).json()) as SandboxStorageSnapshotView;
		expect(purged.local).toEqual({});
		expect(purged.usedBytes).toBe(0);
	});

	it("sandbox/floors 与 sandbox/lore 遵守 I4/I18/CAS/lore_revision 契约", async () => {
		const { running } = await startAuthServer();
		const cookie = await loginCookie(running.origin);
		await authRequest(running.origin, cookie, "/api/stories", {
			method: "POST",
			body: JSON.stringify({ id: "s-floors", title: "楼层与世界书" }),
		});
		await authRequest(running.origin, cookie, "/api/stories/s-floors/import", {
			method: "POST",
			body: JSON.stringify({
				card: {
					format: "json",
					data: JSON.stringify(stCardWithLargeScript()),
				},
			}),
		});
		await authRequest(running.origin, cookie, "/api/stories/s-floors/plugins", {
			method: "PUT",
			body: JSON.stringify({ switches: { "compat.st-card-sandbox": true } }),
		});

		const firstFloor = running.store.getHead("s-floors")?.id;
		if (!firstFloor) throw new Error("缺少初始头节点");
		running.store.appendNode({
			id: "u-turn-1",
			storyId: "s-floors",
			parentId: firstFloor,
			role: "user",
			raw: "探索洞穴",
		});
		const headNode = running.store.appendNode({
			id: "a-turn-2",
			storyId: "s-floors",
			parentId: "u-turn-1",
			role: "assistant",
			raw: "洞穴里微光闪烁。",
		});

		// readFloors 只读窗口默认可用
		const floorsRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors?start=0&end=10",
		);
		expect(floorsRes.status).toBe(200);
		const floorsView = (await floorsRes.json()) as SandboxFloorsView;
		expect(floorsView.messages.map((m) => m.message)).toContain(
			"洞穴里微光闪烁。",
		);

		// mutateFloors 默认被 I18 拒绝 (403)
		const deniedMutate = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					operations: [{ op: "set", message_id: 2, message: "被篡改" }],
				}),
			},
		);
		expect(deniedMutate.status).toBe(403);

		// 显式授予 mutateFloors 与 writeLore
		await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/capabilities",
			{
				method: "POST",
				body: JSON.stringify({ capability: "mutateFloors", granted: true }),
			},
		);
		await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/capabilities",
			{
				method: "POST",
				body: JSON.stringify({ capability: "writeLore", granted: true }),
			},
		);

		// 非头节点正文编辑返回 403 且记入拒收日志
		const nonHeadEdit = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					operations: [{ op: "set", message_id: 0, message: "修改历史正文" }],
				}),
			},
		);
		expect(nonHeadEdit.status).toBe(403);
		expect(
			((await nonHeadEdit.json()) as ApiErrorResponse).error.message,
		).toContain("非头楼层原文只读");

		// 非头节点仅切换 is_hidden 允许通过，且写进派生状态而非修改 nodes.raw
		const hideRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					operations: [{ op: "set", message_id: 0, is_hidden: true }],
				}),
			},
		);
		expect(hideRes.status).toBe(200);
		const renderedHidden = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-floors/render",
				{
					method: "POST",
					body: JSON.stringify({ nodeIds: [firstFloor] }),
				},
			)
		).json()) as StoryRenderView;
		expect(renderedHidden.floors[0]?.isHidden).toBe(true);
		expect(running.store.getNode(firstFloor)?.raw).toContain("故事开场。");

		// 头节点 CAS 冲突校验（错误 expectedHeadId 返回 409）
		const casFail = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					expectedHeadId: "wrong-head-id",
					operations: [{ op: "set", message_id: 2, message: "更新最新" }],
				}),
			},
		);
		expect(casFail.status).toBe(409);

		// 正确 headId：通过 sibling edit 新建节点，原头节点 raw 保持不可变 (I4) 且其他分支既有子孙不截断
		const branchUser = running.store.appendNode({
			storyId: "s-floors",
			parentId: firstFloor,
			role: "user",
			raw: "另一分支既有后续",
			moveHead: false,
		});
		const headEdit = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-floors/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					expectedHeadId: headNode.id,
					operations: [{ op: "set", message_id: 2, message: "改写后的新版本" }],
				}),
			},
		);
		expect(headEdit.status).toBe(200);
		const newHeadId = running.store.getHead("s-floors")?.id;
		expect(newHeadId).not.toBe(headNode.id);
		expect(running.store.getNode(headNode.id)?.raw).toBe("洞穴里微光闪烁。");
		expect(running.store.getNode(newHeadId ?? "")?.raw).toBe("改写后的新版本");
		expect(running.store.getNode(branchUser.id)?.raw).toBe("另一分支既有后续");

		// readLore / writeLore 只改写故事世界书副本并递增 lore_revision
		const loreBefore = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-floors/sandbox/lore",
			)
		).json()) as SandboxLoreView;
		expect(loreBefore.entries.length).toBeGreaterThanOrEqual(1);
		const firstEntry = loreBefore.entries[0];
		if (!firstEntry) throw new Error("缺少世界书条目");
		const loreAfter = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-floors/sandbox/lore",
				{
					method: "POST",
					body: JSON.stringify({
						renderer: "st-helper-host",
						entries: [
							{
								id: firstEntry.id,
								content: "泉水不仅恢复体力，还能净化诅咒。",
							},
						],
					}),
				},
			)
		).json()) as SandboxLoreView;
		expect(loreAfter.loreRevision).toBeGreaterThan(loreBefore.loreRevision);
		expect(loreAfter.entries[0]?.content).toContain("净化诅咒");
	});

	it("Floor 0 的 sandbox/floors 将 swipe_id 与 opening.greetings 双向映射，支持不可变切换开场白分支（I4）", async () => {
		const { running } = await startAuthServer();
		const cookie = await loginCookie(running.origin);
		const g0 = "开场菜单：点击开始";
		const g1 = "路线一：雨夜天台";
		const g2 = "路线二：身份认证界面";
		await authRequest(running.origin, cookie, "/api/stories", {
			method: "POST",
			body: JSON.stringify({ id: "s-greet", title: "多开场卡" }),
		});
		await authRequest(running.origin, cookie, "/api/stories/s-greet/import", {
			method: "POST",
			body: JSON.stringify({
				card: {
					format: "json",
					data: JSON.stringify({
						...stCardWithLargeScript(),
						data: {
							...(stCardWithLargeScript().data as Record<string, unknown>),
							first_mes: g0,
							alternate_greetings: [g1, g2],
						},
					}),
				},
			}),
		});
		await authRequest(running.origin, cookie, "/api/stories/s-greet/plugins", {
			method: "PUT",
			body: JSON.stringify({ switches: { "compat.st-card-sandbox": true } }),
		});
		const firstNode = running.store.getHead("s-greet");
		if (!firstNode) throw new Error("缺少初始开场节点");
		await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-greet/sandbox/capabilities",
			{
				method: "POST",
				body: JSON.stringify({ capability: "mutateFloors", granted: true }),
			},
		);

		const beforeView = (await (
			await authRequest(
				running.origin,
				cookie,
				"/api/stories/s-greet/sandbox/floors?start=0&end=0&includeSwipes=true",
			)
		).json()) as SandboxFloorsView;
		expect(beforeView.messages[0]?.swipe_id).toBe(0);
		expect(beforeView.messages[0]?.swipes).toEqual([g0, g1, g2]);

		// 通过 swipe_id: 2 切换到第 3 条开场白，应新建不可变根兄弟节点而不改 firstNode.raw
		const switchRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-greet/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					expectedHeadId: firstNode.id,
					operations: [{ op: "set", message_id: 0, swipe_id: 2 }],
				}),
			},
		);
		expect(switchRes.status).toBe(200);
		const headAfter = running.store.getHead("s-greet");
		expect(headAfter?.id).not.toBe(firstNode.id);
		expect(headAfter?.parentId).toBeNull();
		expect(headAfter?.raw).toBe(g2);
		expect(running.store.getNode(firstNode.id)?.raw).toBe(g0);

		// 切回 swipe_id: 0 复用既有根节点，不重复新建节点
		const backRes = await authRequest(
			running.origin,
			cookie,
			"/api/stories/s-greet/sandbox/floors",
			{
				method: "POST",
				body: JSON.stringify({
					renderer: "st-helper-host",
					expectedHeadId: headAfter?.id ?? null,
					operations: [{ op: "set", message_id: 0, swipe_id: 0 }],
				}),
			},
		);
		expect(backRes.status).toBe(200);
		expect(running.store.getHead("s-greet")?.id).toBe(firstNode.id);
	});
});
