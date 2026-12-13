import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	emptyHostExtensions,
	readWritingRevision,
	updateGlobalPluginSettings,
} from "@dramaticer/core";
import type {
	ExportStPersonasResponse,
	ImportStPersonasResponse,
	PersonaDto,
	PersonaListResponse,
	SetDefaultPersonaResponse,
	StorySettings,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { StoryRuntimeManager } from "../src/runtime.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-persona-hub-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(options?: {
	readonly dbPath?: string;
	readonly emptyExtensions?: boolean;
}): Promise<{ readonly server: RunningServer; readonly dbPath: string }> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const dbPath = options?.dbPath ?? join(dir, "story.db");
	const server = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		...(options?.emptyExtensions === true
			? { extensions: emptyHostExtensions() }
			: {}),
	});
	onTestFinished(() => server.close());
	return { server, dbPath };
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

describe("全局人设库：默认切换、ST personas.json 互通与游玩页热切换", () => {
	it("支持默认人设持久化、置顶排序与删除时自动清理", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "persist.db");
		const webRoot = join(dir, "web");
		mkdirSync(webRoot, { recursive: true });
		writeFileSync(join(webRoot, "index.html"), "<!doctype html>");

		const first = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		const p1 = (await (
			await reqJson(first.origin, "POST", "/api/personas", {
				name: "人设甲",
				description: "最初的旅人设定。",
			})
		).json()) as PersonaDto;
		const p2 = (await (
			await reqJson(first.origin, "POST", "/api/personas", {
				name: "人设乙",
				description: "擅长推理的档案馆学徒。",
				defaultRoleSlot: "主角",
			})
		).json()) as PersonaDto;

		const setDefRes = await reqJson(
			first.origin,
			"POST",
			`/api/personas/${p1.id}/default`,
			{ isDefault: true },
		);
		expect(setDefRes.status).toBe(200);
		const setDefBody = (await setDefRes.json()) as SetDefaultPersonaResponse;
		expect(setDefBody.defaultPersonaId).toBe(p1.id);
		expect(first.store.getAppValue("personas.defaultPersonaId")).toEqual({
			defaultPersonaId: p1.id,
		});
		expect(existsSync(`${dbPath}.personas.json`)).toBe(false);

		const list1 = (await (
			await reqJson(first.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(list1.defaultPersonaId).toBe(p1.id);
		expect(list1.personas[0]?.id).toBe(p1.id);
		await first.close();

		// 重启服务后默认人设保持不丢失
		const second = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => second.close());

		const listAfterRestart = (await (
			await reqJson(second.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(listAfterRestart.defaultPersonaId).toBe(p1.id);
		expect(listAfterRestart.personas.map((p) => p.id)).toEqual([p1.id, p2.id]);

		// 删除默认人设后自动清空 defaultPersonaId
		const delRes = await reqJson(
			second.origin,
			"DELETE",
			`/api/personas/${p1.id}`,
		);
		expect(delRes.status).toBe(200);
		const listAfterDelete = (await (
			await reqJson(second.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(listAfterDelete.defaultPersonaId).toBeNull();
	});

	it("仅首次读取时把旧 .personas.json 回填到 app_kv，之后不再读写旁路文件", async () => {
		const { server, dbPath } = await startTestServer();
		const first = server.store.createPersona({
			name: "旧默认",
			description: "迁移前的人设",
		});
		const second = server.store.createPersona({
			name: "新默认",
			description: "迁移后的人设",
		});
		const legacyPath = `${dbPath}.personas.json`;
		const legacy = JSON.stringify({ defaultPersonaId: first.id });
		writeFileSync(legacyPath, legacy, "utf8");

		const migrated = (await (
			await reqJson(server.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(migrated.defaultPersonaId).toBe(first.id);
		expect(server.store.getAppValue("personas.defaultPersonaId")).toEqual({
			defaultPersonaId: first.id,
		});

		await reqJson(server.origin, "POST", `/api/personas/${second.id}/default`, {
			isDefault: true,
		});
		expect(readFileSync(legacyPath, "utf8")).toBe(legacy);
		writeFileSync(legacyPath, JSON.stringify({ defaultPersonaId: first.id }));
		const current = (await (
			await reqJson(server.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(current.defaultPersonaId).toBe(second.id);
		await reqJson(server.origin, "POST", `/api/personas/${second.id}/default`, {
			isDefault: false,
		});
		const cleared = (await (
			await reqJson(server.origin, "GET", "/api/personas")
		).json()) as PersonaListResponse;
		expect(cleared.defaultPersonaId).toBeNull();
		expect(readFileSync(legacyPath, "utf8")).toBe(
			JSON.stringify({ defaultPersonaId: first.id }),
		);
	});

	it("支持 POST /api/personas/import-st 预览、去重、重名安全另存与 GET /api/personas/export-st 往返", async () => {
		const { server } = await startTestServer();
		const stRaw = JSON.stringify({
			personas: {
				"apothecary.png": "游方药师",
				"sailor.png": "老水手",
			},
			persona_descriptions: {
				"apothecary.png": {
					description: "携带药箱的江湖郎中。",
					position: 0,
					depth: 2,
					title: "行者",
				},
				"sailor.png": "熟知雾港潮汐的退役舵手。",
			},
			default_persona: "apothecary.png",
		});

		// 1) dryRun 预览不写库
		const previewRes = await reqJson(
			server.origin,
			"POST",
			"/api/personas/import-st",
			{ rawJson: stRaw, dryRun: true },
		);
		expect(previewRes.status).toBe(200);
		const preview = (await previewRes.json()) as ImportStPersonasResponse;
		expect(preview.dryRun).toBe(true);
		expect(preview.totalParsed).toBe(2);
		expect(preview.created).toBe(2);
		expect(preview.imported).toBe(2);
		expect(server.store.listPersonas()).toHaveLength(0);

		// 2) 正式导入并自动采纳默认人设
		const importRes = await reqJson(
			server.origin,
			"POST",
			"/api/personas/import-st",
			{ rawJson: stRaw },
		);
		expect(importRes.status).toBe(200);
		const imported = (await importRes.json()) as ImportStPersonasResponse;
		expect(imported.created).toBe(2);
		expect(imported.skipped).toBe(0);
		expect(imported.defaultPersonaId).not.toBeNull();

		// 3) 重复导入完全相同文件 -> 全部跳过
		const dupRes = await reqJson(
			server.origin,
			"POST",
			"/api/personas/import-st",
			{ rawJson: stRaw },
		);
		expect(dupRes.status).toBe(200);
		const dup = (await dupRes.json()) as ImportStPersonasResponse;
		expect(dup.imported).toBe(0);
		expect(dup.skipped).toBe(2);

		// 4) 同名不同内容 -> 默认安全另存为「游方药师 (2)」
		const conflictRaw = JSON.stringify([
			{ name: "游方药师", description: "新版设定：隐居海崖的草药师。" },
		]);
		const renameRes = await reqJson(
			server.origin,
			"POST",
			"/api/personas/import-st",
			{ rawJson: conflictRaw },
		);
		expect(renameRes.status).toBe(200);
		const renamed = (await renameRes.json()) as ImportStPersonasResponse;
		expect(renamed.renamed).toBe(1);
		expect(renamed.personas[0]?.name).toBe("游方药师 (2)");

		// 5) 导出标准 ST personas.json 并校验可无损解析
		const exportRes = await reqJson(
			server.origin,
			"GET",
			"/api/personas/export-st",
		);
		expect(exportRes.status).toBe(200);
		const exported = (await exportRes.json()) as ExportStPersonasResponse;
		expect(exported.fileName).toBe("personas.json");
		expect(exported.personaCount).toBe(3);
		expect(exported.defaultPersonaId).toBe(imported.defaultPersonaId);
		const exportedDoc = JSON.parse(exported.content) as {
			personas: Record<string, string>;
			default_persona: string;
		};
		expect(Object.values(exportedDoc.personas)).toContain("游方药师");
		expect(Object.values(exportedDoc.personas)).toContain("游方药师 (2)");
		expect(exportedDoc.default_persona).toBe("游方药师.png");
	});

	it("遵循 G10/I15：停用 compat.st-importer 时拒绝导入（403），缺扩展端口时返回 501", async () => {
		const { server } = await startTestServer();
		updateGlobalPluginSettings(server.store, { "compat.st-importer": false });

		const blocked = await reqJson(
			server.origin,
			"POST",
			"/api/personas/import-st",
			{ rawJson: JSON.stringify([{ name: "甲", description: "乙" }]) },
		);
		expect(blocked.status).toBe(403);

		// 导出仍可用（允许玩家随时带走数据）
		const expOk = await reqJson(
			server.origin,
			"GET",
			"/api/personas/export-st",
		);
		expect(expOk.status).toBe(200);

		const bare = await startTestServer({ emptyExtensions: true });
		const noCodec = await reqJson(
			bare.server.origin,
			"GET",
			"/api/personas/export-st",
		);
		expect(noCodec.status).toBe(501);
	});

	it("故事中途热切换主角人设：递增 writing_revision、不改动历史楼层原文（I4），并立即反映到上下文 persona 槽位", async () => {
		const { server } = await startTestServer();
		const createdStory = (await (
			await reqJson(server.origin, "POST", "/api/stories", {
				title: "雾港夜谈",
				persona: "初始主角：迷路的制图师。",
			})
		).json()) as StoryView;

		const floor = server.store.appendNode({
			id: "n-persona-1",
			storyId: createdStory.id,
			parentId: null,
			role: "assistant",
			raw: "钟楼敲响九下，雨滴拍打在石板路上。",
		});

		const revBefore = readWritingRevision(server.store, createdStory.id);
		const runtimeManager = new StoryRuntimeManager({ store: server.store });
		const scopeBefore = await runtimeManager.getScope(createdStory.id);
		const slotBefore = await scopeBefore.providers.persona?.provide({
			slot: "persona",
			storyId: createdStory.id,
			nodeId: floor.id,
			switches: {},
			state: {},
		});
		expect(slotBefore?.messages[0]?.content).toBe(
			"【玩家扮演角色】\n初始主角：迷路的制图师。",
		);

		// 通过既有故事设置接口热切换为新主角人设
		const updateRes = await reqJson(
			server.origin,
			"PUT",
			`/api/stories/${createdStory.id}/settings`,
			{ persona: "新主角：奉命查案的港口督察。" },
		);
		expect(updateRes.status).toBe(200);
		const updatedSettings = (await updateRes.json()) as StorySettings;
		expect(updatedSettings.persona).toBe("新主角：奉命查案的港口督察。");

		// writing_revision 严格递增
		const revAfter = readWritingRevision(server.store, createdStory.id);
		expect(revAfter).toBeGreaterThan(revBefore);

		// 守 I4：已生成楼层原文丝毫未变
		expect(server.store.getNode(floor.id)?.raw).toBe(
			"钟楼敲响九下，雨滴拍打在石板路上。",
		);

		// 下次组装上下文自动重建 scope 并注入新主角人设
		const scopeAfter = await runtimeManager.getScope(createdStory.id);
		const slotAfter = await scopeAfter.providers.persona?.provide({
			slot: "persona",
			storyId: createdStory.id,
			nodeId: floor.id,
			switches: {},
			state: {},
		});
		expect(slotAfter?.messages[0]?.content).toBe(
			"【玩家扮演角色】\n新主角：奉命查案的港口督察。",
		);
	});

	it("POST / PUT / GET /api/personas 完整持久化头像、注入位置/深度/角色与默认角色卡并在重启后保留", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "persona-fields.db");
		const webRoot = join(dir, "web");
		mkdirSync(webRoot, { recursive: true });
		writeFileSync(join(webRoot, "index.html"), "<!doctype html>");

		const first = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});

		const createRes = await reqJson(first.origin, "POST", "/api/personas", {
			name: "林深",
			description: "携带着旧怀表的夜巡人。",
			defaultRoleSlot: "主角",
			avatarMediaId: "blob-avatar-1",
			injectPosition: "in_chat",
			injectDepth: 3,
			injectRole: "system",
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as PersonaDto;
		expect(created.avatarMediaId).toBe("blob-avatar-1");
		expect(created.injectPosition).toBe("in_chat");
		expect(created.injectDepth).toBe(3);
		expect(created.injectRole).toBe("system");

		const updateRes = await reqJson(
			first.origin,
			"PUT",
			`/api/personas/${created.id}`,
			{
				name: "林深·改",
				description: "携带着旧怀表的港口督察。",
				defaultRoleSlot: "调查员",
				avatarMediaId: "blob-avatar-2",
				injectPosition: "after",
				injectDepth: 0,
				injectRole: "user",
			},
		);
		expect(updateRes.status).toBe(200);
		const updated = (await updateRes.json()) as PersonaDto;
		expect(updated.avatarMediaId).toBe("blob-avatar-2");
		expect(updated.injectPosition).toBe("after");
		expect(updated.injectDepth).toBe(0);
		expect(updated.injectRole).toBe("user");
		await first.close();

		const second = await startServer({
			dbPath,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => second.close());

		const listRes = await reqJson(second.origin, "GET", "/api/personas");
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as PersonaListResponse;
		const reloaded = list.personas.find((p) => p.id === created.id);
		expect(reloaded?.avatarMediaId).toBe("blob-avatar-2");
		expect(reloaded?.injectPosition).toBe("after");
		expect(reloaded?.injectDepth).toBe(0);
		expect(reloaded?.injectRole).toBe("user");

		const badDepthRes = await reqJson(
			second.origin,
			"PUT",
			`/api/personas/${created.id}`,
			{ injectDepth: -1 },
		);
		expect(badDepthRes.status).toBe(400);
	});
});
