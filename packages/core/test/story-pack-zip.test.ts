import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type CardDecisionPreferencePayload,
	type ChoicePreferencePayload,
	DEFAULT_CORE_STORY_PACK_CODEC,
	type EditPreferencePayload,
	StoryStore,
	type SwipePreferencePayload,
	emptyHostExtensions,
	exportStoryPack,
	importStoryPack,
	readBackupArchive,
	readLedger,
	readRerollRates,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("开放故事包（.dramaticer.zip）与统一玩家人设库", () => {
	it("personas CRUD：创建、列表、更新、删除与非空校验", () => {
		const { store } = openTempStore();
		const created = store.createPersona({
			name: "药师",
			description: "随身携带药箱与铜秤的游方郎中。",
		});
		expect(created.name).toBe("药师");
		expect(store.listPersonas().map((p) => p.id)).toContain(created.id);

		const updated = store.updatePersona(created.id, {
			name: "游方药师",
			description: "习惯在袖口藏一截艾草。",
		});
		expect(updated.name).toBe("游方药师");
		expect(store.getPersona(created.id)?.description).toContain("艾草");

		expect(() =>
			store.createPersona({ name: "  ", description: "有效" }),
		).toThrow();
		expect(store.deletePersona(created.id)).toBe(true);
		expect(store.getPersona(created.id)).toBeNull();
	});

	it("全树无损导出为人类可读 .dramaticer.zip 并在禁用全部 ST 插件下导入且支持媒体回滚", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-pack-src-media-");
		const dstMediaDir = makeTempDir(".tmp-pack-dst-media-");

		// 即使未注册任何 ST 兼容扩展，core 默认 content.storyPack 仍可直接工作（I15）
		const extensions = {
			...emptyHostExtensions(),
			content: { storyPack: DEFAULT_CORE_STORY_PACK_CODEC },
		};
		expect(extensions.content.storyPack).toBeDefined();

		sourceStore.createStory({ id: "s-orig", title: "青霜客栈" });
		sourceStore.updateStorySettings("s-orig", {
			persona: "负伤北行的旅人",
			characterPrompt: "江湖风雪夜。",
			turnMode: "fast",
		});
		sourceStore.setStoryValue(
			"s-orig",
			"writing.exemplars",
			JSON.stringify(["檐角滴水落进石钵。"]),
		);

		// 多分支楼层树：root -> u1 -> a1 与 u1 -> a1-alt（head 在分支 a1-alt）
		const nRoot = sourceStore.appendNode({
			id: "n-root",
			storyId: "s-orig",
			parentId: null,
			role: "system",
			raw: "系统开场设定。",
		});
		const nUser = sourceStore.appendNode({
			id: "n-u1",
			storyId: "s-orig",
			parentId: nRoot.id,
			role: "user",
			raw: "推门入店。",
		});
		const nMain = sourceStore.appendNode({
			id: "n-a1",
			storyId: "s-orig",
			parentId: nUser.id,
			role: "assistant",
			raw: "店里只有炉火微明。",
		});
		const nAlt = sourceStore.appendNode({
			id: "n-a1-alt",
			storyId: "s-orig",
			parentId: nUser.id,
			role: "assistant",
			raw: "掌柜正把铜灯往窗边推去。",
		});
		sourceStore.setHead("s-orig", nAlt.id);

		sourceStore.appendStateDiffs([
			{
				storyId: "s-orig",
				nodeId: nMain.id,
				op: "set",
				path: ["scene", "location"],
				value: "大堂火塘旁",
				source: "manual",
			},
			{
				storyId: "s-orig",
				nodeId: nAlt.id,
				op: "set",
				path: ["scene", "location"],
				value: "二楼临街雅间",
				source: "manual",
			},
		]);

		sourceStore.savePlayerEdit({
			storyId: "s-orig",
			kind: "wiki",
			target: "林雪",
			value: "左手腕有旧伤",
			locked: true,
			source: "player",
			note: "玩家手动锁定",
			nodeId: nAlt.id,
		});

		const lin = sourceStore.upsertEntity({
			id: "ent-lin",
			storyId: "s-orig",
			kind: "character",
			name: "林雪",
			description: "守夜人",
			source: "manual",
		});
		sourceStore.addEntityAlias(lin.id, "林少侠");
		sourceStore.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-orig",
			roleInStory: "protagonist",
			summary: "前朝剑侍",
			publicProfile: "沉默寡言",
			deepProfile: "怀中藏着旧印",
			secrets: [
				{
					id: "sec-1",
					fact: "实为太守遗孤",
					knownBy: ["林雪"],
					mistakenBeliefs: {},
				},
			],
			habits: ["擦剑"],
		});
		const su = sourceStore.upsertEntity({
			id: "ent-su",
			storyId: "s-orig",
			kind: "character",
			name: "苏晚",
			description: "掌柜",
			source: "manual",
		});
		sourceStore.upsertEntityRelation({
			storyId: "s-orig",
			sourceEntityId: lin.id,
			targetEntityId: su.id,
			relationType: "试探",
			note: "各怀心思",
			anchorNodeId: nAlt.id,
		});
		sourceStore.upsertWorldAxiom({
			storyId: "s-orig",
			title: "夜禁",
			content: "子时后客栈落锁。",
		});
		sourceStore.upsertOpenThread({
			storyId: "s-orig",
			title: "失落铜印",
			status: "open",
			entityIds: [lin.id, su.id],
			sourceNodeId: nAlt.id,
		});
		sourceStore.replaceStoryRules({
			storyId: "s-orig",
			rules: [
				{
					id: "rule-cold",
					label: "寒夜值",
					target: "林雪",
					difficulty: 10,
					resource: null,
				},
			],
		});

		// 写入外部封面图
		const coverBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
		const relMediaPath = "story-media/s-orig/cover-1.png";
		mkdirSync(join(srcMediaDir, "story-media", "s-orig"), { recursive: true });
		writeFileSync(join(srcMediaDir, relMediaPath), coverBytes);
		sourceStore.insertStoryMedia("s-orig", {
			slot: "cover",
			name: "封面",
			fileName: relMediaPath,
			mediaType: "image/png",
			byteSize: coverBytes.length,
		});

		// 导出 ZIP 并验证人类可读文件布局 + M5 sandboxStorage 预留字段
		const exported = exportStoryPack(sourceStore, "s-orig", {
			imagesMediaDir: srcMediaDir,
		});
		expect(exported.fileName).toContain(".dramaticer.zip");
		expect(exported.manifest.sandboxStorage).toEqual({
			schemaReserved: true,
			protocolVersion: "m5",
			entries: [],
		});

		const zipEntries = readBackupArchive(exported.zipBytes);
		const entryKeys = Object.keys(zipEntries);
		expect(entryKeys).toEqual(
			expect.arrayContaining([
				"manifest.yaml",
				"world.yaml",
				"relations.yaml",
				"rules.yaml",
				"style.md",
				"timeline.jsonl",
				"player-edits.yaml",
			]),
		);
		expect(
			entryKeys.some((k) => k.startsWith("entities/") && k.endsWith(".md")),
		).toBe(true);
		expect(entryKeys.some((k) => k.startsWith("media/"))).toBe(true);

		// 导入到新库（全部 ST 插件未加载）
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
			titleOverride: "青霜客栈（导入副本）",
		});
		expect(imported.title).toBe("青霜客栈（导入副本）");
		expect(imported.storyId).not.toBe("s-orig");
		expect(imported.counts.nodes).toBe(4);
		expect(imported.counts.entities).toBe(2);
		expect(imported.counts.axioms).toBe(1);
		expect(imported.counts.rules).toBe(1);
		expect(imported.counts.playerEdits).toBe(1);
		expect(imported.counts.mediaFiles).toBe(1);

		const newStoryId = imported.storyId;
		const importedNodes = targetStore.listStoryNodes(newStoryId);
		expect(importedNodes).toHaveLength(4);
		// 新 ID 不撞旧 ID，头节点落在分支 alt 上，台账视图一致
		expect(importedNodes.map((n) => n.id)).not.toContain("n-a1-alt");
		const headId = imported.headNodeId;
		expect(headId).not.toBeNull();
		if (headId) {
			expect(targetStore.getNode(headId)?.raw).toBe("掌柜正把铜灯往窗边推去。");
			expect(readLedger(targetStore, headId).scene).toMatchObject({
				location: "二楼临街雅间",
			});
		}
		const altSister = importedNodes.find((n) => n.raw === "店里只有炉火微明。");
		expect(altSister).toBeDefined();
		if (altSister) {
			expect(readLedger(targetStore, altSister.id).scene).toMatchObject({
				location: "大堂火塘旁",
			});
		}

		expect(targetStore.listWorldAxioms(newStoryId).map((a) => a.title)).toEqual(
			["夜禁"],
		);
		expect(targetStore.listStoryRules(newStoryId).map((r) => r.id)).toEqual([
			"rule-cold",
		]);
		expect(targetStore.listPlayerEdits(newStoryId)).toHaveLength(1);
		expect(targetStore.getStorySettings(newStoryId).persona).toBe(
			"负伤北行的旅人",
		);

		const importedMedia = targetStore.listStoryMedia(newStoryId);
		expect(importedMedia).toHaveLength(1);
		const importedFile = importedMedia[0]?.fileName;
		expect(importedFile).toBeDefined();
		if (importedFile) {
			expect(existsSync(join(dstMediaDir, importedFile))).toBe(true);
			expect(readFileSync(join(dstMediaDir, importedFile))).toEqual(coverBytes);
		}
	});

	it("swipeNode 产生的 preference_events 与含 ## 标题/代码块/空 summary 的实体无损往返", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-pack-pref-src-");
		const dstMediaDir = makeTempDir(".tmp-pack-pref-dst-");

		sourceStore.createStory({ id: "s-pref", title: "偏好与实体往返测试" });
		const nRoot = sourceStore.appendNode({
			id: "n-root",
			storyId: "s-pref",
			parentId: null,
			role: "system",
			raw: "系统开场。",
		});
		const nUser = sourceStore.appendNode({
			id: "n-user",
			storyId: "s-pref",
			parentId: nRoot.id,
			role: "user",
			raw: "推门而入。",
		});
		const nA1 = sourceStore.appendNode({
			id: "n-a1",
			storyId: "s-pref",
			parentId: nUser.id,
			role: "assistant",
			raw: "烛火摇曳。",
		});
		// swipeNode 会写入 preference_events（TEXT PRIMARY KEY）
		const nSwiped = sourceStore.swipeNode(nA1.id, "掌柜正擦拭一枚铜印。");
		expect(sourceStore.listPreferenceEvents("s-pref")).toHaveLength(1);

		const ent1 = sourceStore.upsertEntity({
			id: "ent-markdown",
			storyId: "s-pref",
			kind: "character",
			name: "沈青",
			description: "表面身份为茶馆说书人",
			source: "manual",
		});
		const richSummary = "简介首行\n## 简介内嵌标题\n简介正文";
		const richPublic =
			"公开内容\n## 内嵌标题\n这里不会丢失\n```markdown\n## 代码块内标题\n```";
		const richDeep =
			"深度内容\n## 秘密\n被劫持的秘密段\n<!-- dramaticer:section:summary -->\n尾部";
		sourceStore.upsertEntityProfile({
			entityId: ent1.id,
			storyId: "s-pref",
			roleInStory: "supporting",
			summary: richSummary,
			publicProfile: richPublic,
			deepProfile: richDeep,
			secrets: [
				{
					id: "s-1",
					fact: "真正持有官印",
					knownBy: ["沈青"],
					mistakenBeliefs: {},
				},
			],
			habits: ["轻敲茶碗"],
		});

		const ent2 = sourceStore.upsertEntity({
			id: "ent-empty-summary",
			storyId: "s-pref",
			kind: "character",
			name: "无名客",
			description: "原始实体描述",
			source: "manual",
		});
		sourceStore.upsertEntityProfile({
			entityId: ent2.id,
			storyId: "s-pref",
			roleInStory: "background",
			summary: "",
			publicProfile: "",
			deepProfile: "仅有深层设定\n## 补充",
			secrets: [],
			habits: [],
		});

		const exported = exportStoryPack(sourceStore, "s-pref", {
			imagesMediaDir: srcMediaDir,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
		});

		expect(imported.headNodeId).not.toBeNull();
		if (imported.headNodeId) {
			expect(targetStore.getNode(imported.headNodeId)?.raw).toBe(nSwiped.raw);
		}
		const prefs = targetStore.listPreferenceEvents(imported.storyId);
		expect(prefs).toHaveLength(1);
		expect(prefs[0]?.kind).toBe("swipe");
		const swipePayload = prefs[0]?.payload as SwipePreferencePayload;
		expect(swipePayload.acceptedNodeId).toBe(prefs[0]?.nodeId);
		expect(targetStore.getNode(swipePayload.abandonedNodeId)).not.toBeNull();
		expect(readRerollRates(targetStore, imported.storyId)).toMatchObject({
			early: { rerolls: 1 },
			late: { rerolls: 0 },
		});

		const dstEntities = targetStore.listEntities(imported.storyId);
		const dstShen = dstEntities.find((e) => e.name === "沈青");
		expect(dstShen?.description).toBe("表面身份为茶馆说书人");
		if (dstShen) {
			const prof = targetStore.getEntityProfile(dstShen.id);
			expect(prof?.summary).toBe(richSummary);
			expect(prof?.publicProfile).toBe(richPublic);
			expect(prof?.deepProfile).toBe(richDeep);
			expect(prof?.secrets.map((s) => s.fact)).toEqual(["真正持有官印"]);
			expect(prof?.habits).toEqual(["轻敲茶碗"]);
		}

		const dstAnon = dstEntities.find((e) => e.name === "无名客");
		expect(dstAnon?.description).toBe("原始实体描述");
		if (dstAnon) {
			const prof = targetStore.getEntityProfile(dstAnon.id);
			expect(prof?.summary).toBe("");
			expect(prof?.publicProfile).toBe("");
			expect(prof?.deepProfile).toBe("仅有深层设定\n## 补充");
		}
	});

	it("readBackupArchive 拒绝目录穿越 ZIP 路径", () => {
		const malicious = zipSync({
			"../escape.txt": strToU8("pwn"),
		});
		expect(() => readBackupArchive(malicious)).toThrow(/非法/);
	});

	it("StoryStore 轻量备份、缺失 Trigger 校验与内存库拒绝", async () => {
		const memStore = StoryStore.open(":memory:");
		onTestFinished(() => memStore.close());
		expect(() => memStore.replaceDatabaseFromFile("ignored.sqlite")).toThrow(
			/内存/,
		);

		const dir = makeTempDir(".tmp-backup-core-");
		const livePath = join(dir, "live.sqlite");
		const backupPath = join(dir, "snap.sqlite");
		const brokenPath = join(dir, "broken.sqlite");

		const liveStore = StoryStore.open(livePath);
		onTestFinished(() => liveStore.close());
		liveStore.createStory({ id: "s-1", title: "热备份故事" });
		const exported = await liveStore.exportLightBackup(backupPath);
		expect(exported.sizeBytes).toBeGreaterThan(0);

		const broken = new Database(brokenPath);
		broken.pragma("user_version = 94");
		broken.exec(
			"CREATE TABLE stories (id TEXT PRIMARY KEY); CREATE TABLE nodes (id TEXT PRIMARY KEY);",
		);
		broken.close();
		expect(() => liveStore.replaceDatabaseFromFile(brokenPath)).toThrow(
			/Trigger|触发器|nodes_immutable/,
		);

		liveStore.createStory({ id: "s-extra", title: "恢复前临时故事" });
		const swapped = liveStore.replaceDatabaseFromFile(backupPath);
		expect(swapped.bumpedStoryIds).toContain("s-1");
		expect(liveStore.getStory("s-extra")).toBeNull();
		expect(liveStore.getStory("s-1")?.title).toBe("热备份故事");
	});

	it("preference_events.payload 中的 swipe/edit/card_decision ID 在导入后准确重映射并保持 reroll-stats 一致", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-pack-remap-src-");
		const dstMediaDir = makeTempDir(".tmp-pack-remap-dst-");

		sourceStore.createStory({ id: "s-remap", title: "偏好载荷重映射测试" });
		const nRoot = sourceStore.appendNode({
			id: "n-root",
			storyId: "s-remap",
			parentId: null,
			role: "system",
			raw: "开场。",
		});
		const nUser1 = sourceStore.appendNode({
			id: "n-u1",
			storyId: "s-remap",
			parentId: nRoot.id,
			role: "user",
			raw: "走进客栈。",
		});
		const nA1 = sourceStore.appendNode({
			id: "n-a1",
			storyId: "s-remap",
			parentId: nUser1.id,
			role: "assistant",
			raw: "初版回复。",
		});
		const nSwiped = sourceStore.swipeNode(nA1.id, "重抽回复。");
		// 带原因的 swipe 偏好记录（同一楼层多条 swipe 均应保留在 early）
		const nSwiped2 = sourceStore.appendReplyVariant(nA1.id, "第三版回复。");
		sourceStore.setHead("s-remap", nSwiped2.id);
		sourceStore.recordPreference({
			storyId: "s-remap",
			nodeId: nSwiped2.id,
			kind: "swipe",
			payload: {
				abandonedNodeId: nSwiped.id,
				acceptedNodeId: nSwiped2.id,
				reason: "off-character",
			},
		});

		// editNode 产生 edit preference_event
		const nEdited = sourceStore.editNode(nSwiped2.id, "玩家润色后的回复。");

		// choice preference_event
		sourceStore.recordPreference({
			storyId: "s-remap",
			nodeId: nUser1.id,
			kind: "choice",
			payload: { choiceText: "先观察掌柜神色" },
		});

		// ledger_change_cards + card_decision preference_event
		const srcCard = sourceStore.upsertLedgerChangeCard({
			id: "card-orig-1",
			storyId: "s-remap",
			source: "model",
			sourceNodeId: nEdited.id,
			text: "时辰推进至子时",
			diffs: [{ op: "set", path: ["time", "current"], value: "子时" }],
			before: [{ path: ["time", "current"], existed: true, value: "戌时" }],
			status: "pending",
		});
		sourceStore.updateLedgerChangeCardStatus(
			srcCard.id,
			"approved",
			"2026-12-05T00:00:00Z",
		);

		const beforeRates = readRerollRates(sourceStore, "s-remap");
		expect(beforeRates.early.rerolls).toBe(2);
		expect(beforeRates.late.rerolls).toBe(0);

		const exported = exportStoryPack(sourceStore, "s-remap", {
			imagesMediaDir: srcMediaDir,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
		});

		const importedPrefs = targetStore.listPreferenceEvents(imported.storyId);
		expect(importedPrefs).toHaveLength(5);

		const swipePrefs = importedPrefs.filter((p) => p.kind === "swipe");
		expect(swipePrefs).toHaveLength(2);
		for (const sp of swipePrefs) {
			const payload = sp.payload as SwipePreferencePayload;
			expect(payload.acceptedNodeId).toBe(sp.nodeId);
			expect(payload.acceptedNodeId).not.toBe(nSwiped.id);
			expect(payload.acceptedNodeId).not.toBe(nSwiped2.id);
			expect(payload.abandonedNodeId).not.toBe(nA1.id);
			expect(payload.abandonedNodeId).not.toBe(nSwiped.id);
			expect(targetStore.getNode(payload.abandonedNodeId)).not.toBeNull();
			expect(targetStore.getNode(payload.acceptedNodeId)).not.toBeNull();
		}
		expect((swipePrefs[1]?.payload as SwipePreferencePayload).reason).toBe(
			"off-character",
		);

		const editPref = importedPrefs.find((p) => p.kind === "edit");
		expect(editPref).toBeDefined();
		if (editPref) {
			const payload = editPref.payload as EditPreferencePayload;
			expect(payload.afterNodeId).toBe(editPref.nodeId);
			expect(payload.beforeNodeId).not.toBe(nSwiped2.id);
			expect(payload.afterNodeId).not.toBe(nEdited.id);
			expect(targetStore.getNode(payload.beforeNodeId)).not.toBeNull();
			expect(targetStore.getNode(payload.afterNodeId)).not.toBeNull();
		}

		const choicePref = importedPrefs.find((p) => p.kind === "choice");
		expect(choicePref).toBeDefined();
		if (choicePref) {
			const payload = choicePref.payload as ChoicePreferencePayload;
			expect(payload.choiceText).toBe("先观察掌柜神色");
		}

		const importedCards = targetStore.listLedgerChangeCards(imported.storyId);
		expect(importedCards).toHaveLength(1);
		const importedCard = importedCards[0];
		expect(importedCard).toBeDefined();
		expect(importedCard?.id).not.toBe(srcCard.id);
		const cardPref = importedPrefs.find((p) => p.kind === "card_decision");
		expect(cardPref).toBeDefined();
		if (cardPref && importedCard) {
			const payload = cardPref.payload as CardDecisionPreferencePayload;
			expect(payload.cardId).toBe(importedCard.id);
			expect(payload.decision).toBe("approved");
			expect(importedCard.sourceNodeId).toBe(cardPref.nodeId);
		}

		const afterRates = readRerollRates(targetStore, imported.storyId);
		expect(afterRates.early).toEqual(beforeRates.early);
		expect(afterRates.late).toEqual(beforeRates.late);
		expect(afterRates.total).toEqual(beforeRates.total);

		// 历史或畸形 payload JSON 在导入时应优雅回退保留原文而非中断
		const snapshot = sourceStore.readStoryPackSnapshot("s-remap");
		const nodeIdMap = new Map<string, string>();
		for (const node of snapshot.nodes) {
			nodeIdMap.set(String(node.id), `legacy-${String(node.id)}`);
		}
		const entityIdMap = new Map<string, string>();
		const legacyOutcome = targetStore.importStoryPackSnapshot(
			{
				...snapshot,
				preferenceEvents: [
					...snapshot.preferenceEvents,
					{
						id: "legacy-malformed-1",
						story_id: "s-remap",
						node_id: nEdited.id,
						kind: "swipe",
						payload: "{not-valid-json",
						created_at: "2026-12-05T00:01:00Z",
					},
					{
						id: "legacy-non-obj-2",
						story_id: "s-remap",
						node_id: nEdited.id,
						kind: "choice",
						payload: "null",
						created_at: "2026-12-05T00:02:00Z",
					},
				],
			},
			{ nodeIdMap, entityIdMap },
		);
		const rawLegacyRows = targetStore.readStoryPackSnapshot(
			legacyOutcome.storyId,
		).preferenceEvents;
		expect(rawLegacyRows.map((r) => r.payload)).toContain("{not-valid-json");
		expect(rawLegacyRows.map((r) => r.payload)).toContain("null");
	});
});
