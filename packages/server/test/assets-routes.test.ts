import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CharacterProfileDto,
	CharacterProfileListResponse,
	DeleteCharacterProfileResponse,
	DeleteLoreLibraryLinkResponse,
	DeleteLoreLibraryResponse,
	DeleteQuickReplySetResponse,
	DeleteTextTransformResponse,
	LoreLibraryDto,
	LoreLibraryEntryDto,
	LoreLibraryLinksResponse,
	LoreLibraryListResponse,
	MediaBlobUploadResponse,
	QuickReplySetDto,
	QuickReplySetListResponse,
	StartStoryFromProfileResponse,
	TextTransformDto,
	TextTransformListResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-assets-routes-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

async function reqJson(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

function sampleLoreEntry(id: string): LoreLibraryEntryDto {
	return {
		id,
		name: "雾港铁律",
		enabled: true,
		keywords: ["雾港", "灯塔"],
		secondaryKeywords: ["夜巡"],
		keywordLogic: "and",
		content: "入夜后灯塔禁行。",
		position: "before",
		depth: 4,
		role: "system",
		probability: 90,
		scanDepth: 6,
		caseSensitive: false,
		wholeWord: true,
		useRecursion: true,
		preventRecursion: false,
		delayScanRecursion: false,
		sticky: 2,
		cooldown: 1,
		delay: 0,
		inclusionGroup: null,
		groupWeight: 100,
		priority: 10,
		characterFilter: [],
		vectorized: true,
		ext: {},
	};
}

// 最小 1x1 合法 PNG 字节
const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2d8AAAAASUVORK5CYII=",
	"base64",
);

describe("W1-A 一等资产库服务端路由", () => {
	it("角色档案 CRUD、以此开新故事（绑定 cardId 与开场白）及软删往返", async () => {
		const srv = await startTestServer();
		const createRes = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/profiles",
			{
				name: "沈砚",
				tags: ["悬疑", "侦探"],
				folder: "主角组",
				favorite: true,
				creatorNotes: "旧港调查员",
				payloadJson: JSON.stringify({
					description: "冷静克制的港务调查员",
					personality: "敏锐、寡言",
					scenario: "雨夜码头",
					firstMes: "雨点打在码头铁门上，沈砚收起伞抬头看你。",
				}),
			},
		);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as CharacterProfileDto;
		expect(created.name).toBe("沈砚");
		expect(created.favorite).toBe(true);
		expect(created.tags).toEqual(["悬疑", "侦探"]);

		const listRes = await fetch(
			`${srv.origin}/api/assets/profiles?search=${encodeURIComponent("侦探")}&favorite=true`,
		);
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as CharacterProfileListResponse;
		expect(list.total).toBe(1);
		expect(list.profiles[0]?.id).toBe(created.id);

		const patchRes = await reqJson(
			srv.origin,
			"PATCH",
			`/api/assets/profiles/${created.id}`,
			{ name: "沈砚 · 改", folder: "核心组" },
		);
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as CharacterProfileDto;
		expect(patched.name).toBe("沈砚 · 改");
		expect(patched.folder).toBe("核心组");

		const startRes = await reqJson(
			srv.origin,
			"POST",
			`/api/assets/profiles/${created.id}/start-story`,
			{ title: "雾港夜案" },
		);
		expect(startRes.status).toBe(201);
		const started = (await startRes.json()) as StartStoryFromProfileResponse;
		expect(started.profileId).toBe(created.id);
		expect(started.story.title).toBe("雾港夜案");
		expect(srv.store.getStoryCardId(started.story.id)).toBe(created.id);
		const path = srv.store.getPathToHead(started.story.id);
		expect(path).toHaveLength(1);
		expect(path[0]?.raw).toContain("沈砚收起伞");

		const delRes = await reqJson(
			srv.origin,
			"DELETE",
			`/api/assets/profiles/${created.id}`,
		);
		expect(delRes.status).toBe(200);
		expect(
			((await delRes.json()) as DeleteCharacterProfileResponse).deleted,
		).toBe(true);
		const afterDel = await fetch(
			`${srv.origin}/api/assets/profiles/${created.id}`,
		);
		expect(afterDel.status).toBe(404);
	});

	it("设定库 CRUD 与故事多设定库绑定（GET/PUT/DELETE /api/stories/:id/lore-libraries）", async () => {
		const srv = await startTestServer();
		const story = srv.store.createStory({ title: "设定测试故事" });

		const lib1Res = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/lore-libraries",
			{
				name: "雾港地理志",
				description: "港口与潮汐设定",
				entries: [sampleLoreEntry("e-1")],
			},
		);
		expect(lib1Res.status).toBe(201);
		const lib1 = (await lib1Res.json()) as LoreLibraryDto;
		expect(lib1.entries[0]?.vectorized).toBe(true);

		const lib2Res = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/lore-libraries",
			{ name: "禁忌器物志", description: "器物清单", entries: [] },
		);
		expect(lib2Res.status).toBe(201);
		const lib2 = (await lib2Res.json()) as LoreLibraryDto;

		const listRes = await fetch(`${srv.origin}/api/assets/lore-libraries`);
		expect(listRes.status).toBe(200);
		expect(
			((await listRes.json()) as LoreLibraryListResponse).libraries,
		).toHaveLength(2);

		const patchRes = await reqJson(
			srv.origin,
			"PATCH",
			`/api/assets/lore-libraries/${lib1.id}`,
			{ description: "港口与潮汐修订版" },
		);
		expect(patchRes.status).toBe(200);
		expect(((await patchRes.json()) as LoreLibraryDto).description).toBe(
			"港口与潮汐修订版",
		);

		// 批量绑定两个设定库到同一故事
		const putBatchRes = await reqJson(
			srv.origin,
			"PUT",
			`/api/stories/${story.id}/lore-libraries`,
			{
				links: [
					{ libraryId: lib1.id, enabled: true, priority: 20 },
					{ libraryId: lib2.id, enabled: false, priority: 5 },
				],
			},
		);
		expect(putBatchRes.status).toBe(200);
		const links = (await putBatchRes.json()) as LoreLibraryLinksResponse;
		expect(links.links).toHaveLength(2);
		expect(links.links[0]?.libraryId).toBe(lib1.id);

		// 单条解绑
		const unbindRes = await reqJson(
			srv.origin,
			"DELETE",
			`/api/stories/${story.id}/lore-libraries/${lib2.id}`,
		);
		expect(unbindRes.status).toBe(200);
		expect(
			((await unbindRes.json()) as DeleteLoreLibraryLinkResponse).deleted,
		).toBe(true);

		const getLinksRes = await fetch(
			`${srv.origin}/api/stories/${story.id}/lore-libraries`,
		);
		const remaining = (await getLinksRes.json()) as LoreLibraryLinksResponse;
		expect(remaining.links).toHaveLength(1);
		expect(remaining.links[0]?.libraryId).toBe(lib1.id);

		const delLibRes = await reqJson(
			srv.origin,
			"DELETE",
			`/api/assets/lore-libraries/${lib2.id}`,
		);
		expect(delLibRes.status).toBe(200);
		expect(
			((await delLibRes.json()) as DeleteLoreLibraryResponse).deleted,
		).toBe(true);
	});

	it("文本变换 CRUD 及正则语法 / ReDoS 安全校验", async () => {
		const srv = await startTestServer();
		const invalidSyntax = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/text-transforms",
			{ name: "非法语法", findRegex: "[unclosed", replaceString: "" },
		);
		expect(invalidSyntax.status).toBe(400);

		const redosAttempt = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/text-transforms",
			{ name: "嵌套量词", findRegex: "(a+)+$", replaceString: "" },
		);
		expect(redosAttempt.status).toBe(400);

		const createRes = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/text-transforms",
			{
				name: "剥离思考标签",
				findRegex: "<think>[\\s\\S]*?</think>",
				replaceString: "",
				displayOnly: true,
				promptOnly: false,
				minDepth: 0,
				maxDepth: 20,
				sortOrder: 1,
			},
		);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as TextTransformDto;
		expect(created.displayOnly).toBe(true);

		const patchRes = await reqJson(
			srv.origin,
			"PATCH",
			`/api/assets/text-transforms/${created.id}`,
			{ disabled: true, sortOrder: 5 },
		);
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as TextTransformDto;
		expect(patched.disabled).toBe(true);
		expect(patched.sortOrder).toBe(5);

		const listRes = await fetch(
			`${srv.origin}/api/assets/text-transforms?disabled=true`,
		);
		expect(
			((await listRes.json()) as TextTransformListResponse).transforms,
		).toHaveLength(1);

		const delRes = await reqJson(
			srv.origin,
			"DELETE",
			`/api/assets/text-transforms/${created.id}`,
		);
		expect(delRes.status).toBe(200);
		expect(((await delRes.json()) as DeleteTextTransformResponse).deleted).toBe(
			true,
		);
	});

	it("快捷指令 CRUD 原子持久化至 SQLite app_kv（quick_reply_sets）", async () => {
		const srv = await startTestServer();
		const createRes = await reqJson(
			srv.origin,
			"POST",
			"/api/assets/quick-replies",
			{
				name: "常用推进指令",
				scope: "global",
				description: "一键推进与视角切换",
				enabled: true,
				items: [
					{
						id: "item-1",
						label: "继续描写",
						message: "请延续当前氛围继续推进一幕。",
						order: 0,
					},
				],
			},
		);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as QuickReplySetDto;
		expect(created.items).toHaveLength(1);
		expect(srv.store.getAppValue("quick_reply_sets")).toBeTruthy();

		const patchRes = await reqJson(
			srv.origin,
			"PATCH",
			`/api/assets/quick-replies/${created.id}`,
			{ enabled: false, scope: "story", scopeId: "story-abc" },
		);
		expect(patchRes.status).toBe(200);
		const patched = (await patchRes.json()) as QuickReplySetDto;
		expect(patched.scope).toBe("story");
		expect(patched.scopeId).toBe("story-abc");

		const filtered = (await (
			await fetch(`${srv.origin}/api/assets/quick-replies?scope=story`)
		).json()) as QuickReplySetListResponse;
		expect(filtered.sets).toHaveLength(1);

		const delRes = await reqJson(
			srv.origin,
			"DELETE",
			`/api/assets/quick-replies/${created.id}`,
		);
		expect(delRes.status).toBe(200);
		expect(((await delRes.json()) as DeleteQuickReplySetResponse).deleted).toBe(
			true,
		);
	});

	it("媒体块上传（JSON base64 + 二进制去重 + MIME 白名单）与 GET ETag 304 缓存", async () => {
		const srv = await startTestServer();
		const badMime = await reqJson(srv.origin, "POST", "/api/media/blobs", {
			contentBase64: Buffer.from("<script>alert(1)</script>").toString(
				"base64",
			),
			mimeType: "text/html",
			kind: "attachment",
		});
		expect(badMime.status).toBe(400);

		const uploadRes = await reqJson(srv.origin, "POST", "/api/media/blobs", {
			contentBase64: TINY_PNG.toString("base64"),
			mimeType: "image/png",
			kind: "avatar",
			filename: "avatar.png",
		});
		expect(uploadRes.status).toBe(201);
		const uploaded = (await uploadRes.json()) as MediaBlobUploadResponse;
		expect(uploaded.blob.mimeType).toBe("image/png");
		expect(uploaded.url).toBe(`/api/media/blobs/${uploaded.blob.id}`);

		// 相同内容二进制上传触发内容寻址去重，返回同一 id
		const rawRes = await fetch(
			`${srv.origin}/api/media/blobs?kind=avatar&filename=dup.png`,
			{
				method: "POST",
				headers: { "Content-Type": "image/png" },
				body: TINY_PNG,
			},
		);
		expect(rawRes.status).toBe(201);
		const dup = (await rawRes.json()) as MediaBlobUploadResponse;
		expect(dup.blob.id).toBe(uploaded.blob.id);

		// GET 返回 200 + 不可变缓存 + ETag，二次带 If-None-Match 返回 304
		const firstGet = await fetch(`${srv.origin}${uploaded.url}`);
		expect(firstGet.status).toBe(200);
		const etag = firstGet.headers.get("etag");
		expect(etag).toBeTruthy();
		expect(firstGet.headers.get("cache-control")).toContain("immutable");
		const gotBytes = Buffer.from(await firstGet.arrayBuffer());
		expect(gotBytes.equals(TINY_PNG)).toBe(true);

		const secondGet = await fetch(`${srv.origin}${uploaded.url}`, {
			headers: { "If-None-Match": etag ?? "" },
		});
		expect(secondGet.status).toBe(304);
	});
});
