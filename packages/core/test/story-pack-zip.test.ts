import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { strToU8, zipSync } from "fflate";
import * as sqliteVec from "sqlite-vec";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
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
import { applyMigrations } from "../src/store/migrations.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("开放故事包（.dramaticer.zip）与统一玩家人设库", () => {
	it("故事包往返 cardId、设定库绑定与演职员，并重映射设定库 id 且兼容旧快照", () => {
		const source = openTempStore().store;
		const profile = source.createCharacterProfile({
			name: "角色",
			payloadJson: "{}",
		});
		const story = source.createStory({ title: "绑定故事", cardId: profile.id });
		const node = source.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "开始旅途。",
		});
		source.replaceDirectorCandidateActions({
			storyId: story.id,
			nodeId: node.id,
			actions: [{ kind: "action", text: "推开城门" }],
		});
		const library = source.createLoreLibrary({
			id: "source-book",
			name: "世界设定",
		});
		source.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: true,
			priority: 7,
			updatedAt: "now",
		});
		const file = makeTempDir(".tmp-pack-assets-");
		const exported = exportStoryPack(source, story.id, {
			imagesMediaDir: file,
		});

		const target = openTempStore().store;
		target.createLoreLibrary({ id: "source-book", name: "目标已有设定" });
		const imported = importStoryPack(target, exported.zipBytes, {
			imagesMediaDir: file,
		}).storyId;
		expect(target.getStory(imported)?.cardId).toBe(profile.id);
		const importedNode = target.listStoryNodes(imported)[0];
		expect(importedNode).toBeDefined();
		expect(
			target.listDirectorCandidateActions(importedNode?.id ?? ""),
		).toMatchObject([{ text: "推开城门" }]);
		const links = target.listLoreLibraryLinks(imported);
		expect(links).toHaveLength(1);
		expect(links[0]).toMatchObject({ enabled: true, priority: 7 });
		expect(links[0]?.libraryId).not.toBe("source-book");
		expect(target.getLoreLibrary("source-book")?.name).toBe("目标已有设定");
		expect(target.getLoreLibrary(links[0]?.libraryId ?? "")?.name).toBe(
			"世界设定",
		);

		const legacyEntries = readBackupArchive(exported.zipBytes);
		const {
			characterProfiles: _characterProfiles,
			textTransforms: _textTransforms,
			storyCastMembers: _storyCastMembers,
			mediaBlobs: _mediaBlobs,
			...legacyWorld
		} = parseYaml(
			new TextDecoder().decode(legacyEntries["world.yaml"]),
		) as Record<string, unknown>;
		legacyEntries["world.yaml"] = strToU8(stringifyYaml(legacyWorld));
		const legacyZipImported = importStoryPack(target, zipSync(legacyEntries), {
			imagesMediaDir: file,
		});
		expect(target.getStory(legacyZipImported.storyId)?.cardId).toBe(profile.id);

		const snapshot = target.readStoryPackSnapshot(imported);
		const directNodeIdMap = new Map(
			snapshot.nodes.map((row) => [String(row.id), `direct-${String(row.id)}`]),
		);
		const legacy = {
			...snapshot,
			loreLibraries: undefined,
			loreLibraryLinks: undefined,
		};
		const legacyStoryId = target.importStoryPackSnapshot(
			legacy as typeof snapshot,
			{ nodeIdMap: directNodeIdMap, entityIdMap: new Map() },
		).storyId;
		expect(target.getStory(legacyStoryId)?.cardId).toBe(profile.id);
		expect(target.listLoreLibraryLinks(legacyStoryId)).toEqual([]);
		expect(() =>
			target.importStoryPackSnapshot(
				{ ...snapshot, loreLibraries: [] } as typeof snapshot,
				{ nodeIdMap: directNodeIdMap, entityIdMap: new Map() },
			),
		).toThrow("故事包缺少绑定设定库");
	});

	it("角色档案、设定库、文本变换、演职员与头像媒体自包含导入并按内容复用或创建冲突副本", () => {
		const source = openTempStore().store;
		const target = openTempStore().store;
		const avatarBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
		const avatar = source.putMediaBlob({
			id: "source-avatar",
			content: avatarBytes,
			mimeType: "image/png",
			kind: "avatar",
			filename: "主角.png",
		});
		const profile = source.createCharacterProfile({
			id: "pack-profile",
			name: "自包含角色",
			avatarMediaId: avatar.id,
			payloadJson: '{"source":true}',
		});
		const story = source.createStory({ title: "资产故事", cardId: profile.id });
		const node = source.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "开场。",
		});
		const library = source.createLoreLibrary({
			id: "pack-book",
			name: "共享设定",
			description: "相同内容",
			ext: { region: "北境" },
		});
		source.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: true,
			priority: 3,
			updatedAt: "now",
		});
		const sameTransform = {
			id: "pack-transform-same",
			name: "相同变换",
			findRegex: "old",
			replaceString: "new",
		};
		const conflictTransform = {
			id: "pack-transform-conflict",
			name: "冲突变换",
			findRegex: "left",
			replaceString: "right",
		};
		source.createTextTransform(sameTransform);
		source.createTextTransform(conflictTransform);
		const deletedTransform = source.createTextTransform({
			id: "pack-transform-deleted",
			name: "已删除变换",
			findRegex: "gone",
			replaceString: "",
		});
		source.deleteTextTransform(deletedTransform.id);
		source.insertStoryMedia(story.id, {
			slot: "portrait",
			name: "头像",
			fileName: `blobs/${avatar.sha256.slice(0, 2)}/${avatar.sha256}`,
			mediaType: "image/png",
			byteSize: avatarBytes.length,
		});
		source.extensionDb
			.prepare(
				"INSERT INTO background_assets (id, story_id, scene_key, media_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run(
				"background-1",
				story.id,
				"tavern",
				`blobs/${avatar.sha256.slice(0, 2)}/${avatar.sha256}`,
				"now",
				"now",
			);

		const targetAvatar = target.putMediaBlob({
			content: avatarBytes,
			mimeType: "image/png",
			kind: "avatar",
			filename: "目标已有.png",
		});
		target.createCharacterProfile({
			id: profile.id,
			name: profile.name,
			avatarMediaId: targetAvatar.id,
			payloadJson: profile.payloadJson,
		});
		const reusedLibrary = target.createLoreLibrary({
			id: "target-book",
			name: library.name,
			description: library.description,
			ext: library.ext,
		});
		target.createTextTransform(sameTransform);
		target.createTextTransform({
			...conflictTransform,
			replaceString: "目标内容",
		});

		const snapshot = source.readStoryPackSnapshot(story.id);
		expect(snapshot.characterProfiles?.[0]?.id).toBe(profile.id);
		expect(snapshot.textTransforms?.map((row) => row.id)).not.toContain(
			deletedTransform.id,
		);
		expect(snapshot.mediaBlobIds).toEqual([avatar.id]);
		expect(snapshot.mediaBlobs).toHaveLength(1);

		const exported = exportStoryPack(source, story.id, {
			imagesMediaDir: makeTempDir(".tmp-pack-assets-src-"),
		});
		expect(exported.manifest.media).toContainEqual(
			expect.objectContaining({
				kind: "media-blob",
				blobId: avatar.id,
				sha256: avatar.sha256,
			}),
		);
		const imported = importStoryPack(target, exported.zipBytes, {
			imagesMediaDir: makeTempDir(".tmp-pack-assets-dst-"),
		});
		expect(target.getStory(imported.storyId)?.cardId).toBe(profile.id);
		expect(target.getCharacterProfile(profile.id)?.name).toBe(profile.name);
		expect(target.getCharacterProfile(profile.id)?.avatarMediaId).toBe(
			targetAvatar.id,
		);
		expect(target.listLoreLibraryLinks(imported.storyId)[0]?.libraryId).toBe(
			reusedLibrary.id,
		);
		expect(target.getTextTransform(sameTransform.id)?.replaceString).toBe(
			"new",
		);
		expect(target.getTextTransform(conflictTransform.id)?.replaceString).toBe(
			"目标内容",
		);
		const importedSnapshot = target.readStoryPackSnapshot(imported.storyId);
		expect(importedSnapshot.textTransforms).toHaveLength(3);
		expect(importedSnapshot.mediaBlobs).toHaveLength(1);
		expect(target.listMediaBlobsByIds([avatar.id])).toHaveLength(0);
		expect(target.getMediaBlob(targetAvatar.id)?.filename).toBe("目标已有.png");
		expect(target.listStoryNodes(imported.storyId)[0]?.id).not.toBe(node.id);
	});

	it("角色档案 id 冲突时创建副本并重映射故事绑定，不覆盖目标资产", () => {
		const source = openTempStore().store;
		const target = openTempStore().store;
		source.createCharacterProfile({
			id: "conflict-profile",
			name: "源角色",
			payloadJson: '{"owner":"source"}',
		});
		const story = source.createStory({
			title: "冲突故事",
			cardId: "conflict-profile",
		});
		target.createCharacterProfile({
			id: "conflict-profile",
			name: "目标角色",
			payloadJson: '{"owner":"target"}',
		});
		const exported = exportStoryPack(source, story.id, { imagesMediaDir: "" });
		const imported = importStoryPack(target, exported.zipBytes, {
			imagesMediaDir: makeTempDir(".tmp-pack-card-conflict-"),
		});
		const importedProfileId = target.getStory(imported.storyId)?.cardId;
		expect(importedProfileId).toBeDefined();
		expect(importedProfileId).not.toBe("conflict-profile");
		expect(target.getCharacterProfile("conflict-profile")?.name).toBe(
			"目标角色",
		);
		expect(target.getCharacterProfile(importedProfileId ?? "")?.name).toBe(
			"源角色",
		);
	});

	it("结构化沙箱条目重映射节点，玩家编辑同步标识每次导入重新生成", () => {
		const source = openTempStore().store;
		const target = openTempStore().store;
		const story = source.createStory({ title: "沙箱故事" });
		const node = source.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "开场。",
		});
		source.setSandboxStorageItem(story.id, "local", "theme", "dark");
		source.setSandboxStorageItem(story.id, "message", "note", "批注", {
			nodeId: node.id,
		});
		source.setSandboxStorageItem(story.id, "script", "cache", "结果", {
			nodeId: node.id,
			scriptId: "script-1",
		});
		source.savePlayerEdit({
			storyId: story.id,
			kind: "wiki",
			target: "角色",
			value: "设定",
			nodeId: node.id,
		});
		const sourceSyncUid = source.readStoryPackSnapshot(story.id).playerEdits[0]
			?.sync_uid;
		expect(sourceSyncUid).toBeTypeOf("string");

		const exported = exportStoryPack(source, story.id, { imagesMediaDir: "" });
		const options = { imagesMediaDir: makeTempDir(".tmp-pack-sandbox-dst-") };
		const first = importStoryPack(target, exported.zipBytes, options);
		const second = importStoryPack(target, exported.zipBytes, options);
		const firstSnapshot = target.readStoryPackSnapshot(first.storyId);
		const secondSnapshot = target.readStoryPackSnapshot(second.storyId);
		const firstNode = target.listStoryNodes(first.storyId)[0];
		expect(firstNode?.id).not.toBe(node.id);
		expect(firstSnapshot.sandboxStorage).toContainEqual(
			expect.objectContaining({
				scopeKind: "message",
				nodeId: firstNode?.id,
				scriptId: null,
			}),
		);
		expect(firstSnapshot.sandboxStorage).toContainEqual(
			expect.objectContaining({
				scopeKind: "script",
				nodeId: firstNode?.id,
				scriptId: "script-1",
			}),
		);
		expect(firstSnapshot.playerEdits[0]?.sync_uid).not.toBe(sourceSyncUid);
		expect(secondSnapshot.playerEdits[0]?.sync_uid).not.toBe(sourceSyncUid);
		expect(secondSnapshot.playerEdits[0]?.sync_uid).not.toBe(
			firstSnapshot.playerEdits[0]?.sync_uid,
		);

		const entries = readBackupArchive(exported.zipBytes);
		const manifest = parseYaml(
			new TextDecoder().decode(entries["manifest.yaml"]),
		) as { sandboxStorage: { entries: Record<string, unknown>[] } };
		manifest.sandboxStorage.entries = [
			{ scope: "local", key: "theme", value: "dark", updatedAt: "now" },
		];
		entries["manifest.yaml"] = strToU8(stringifyYaml(manifest));
		const legacy = importStoryPack(target, zipSync(entries), options);
		expect(
			target.readStoryPackSnapshot(legacy.storyId).sandboxStorage[0],
		).toMatchObject({ scopeKind: "local", nodeId: null, scriptId: null });
	});

	it("媒体写入后事务失败会清理本轮新增磁盘文件", () => {
		const source = openTempStore().store;
		const { store: target, path } = openTempStore();
		const bytes = new Uint8Array([3, 1, 4, 1, 5]);
		const blob = source.putMediaBlob({
			content: bytes,
			mimeType: "image/png",
			kind: "avatar",
		});
		source.createCharacterProfile({
			name: "回滚角色",
			avatarMediaId: blob.id,
			payloadJson: "{}",
		});
		const story = source.createStory({ title: "回滚故事" });
		source.setStoryValue(story.id, "rollback.key", "值");
		source.extensionDb
			.prepare(
				"UPDATE stories SET card_id = (SELECT id FROM character_profiles LIMIT 1) WHERE id = ?",
			)
			.run(story.id);
		const exported = exportStoryPack(source, story.id, { imagesMediaDir: "" });
		const entries = readBackupArchive(exported.zipBytes);
		const world = parseYaml(
			new TextDecoder().decode(entries["world.yaml"]),
		) as { storyKv: Record<string, unknown>[] };
		world.storyKv.push(world.storyKv[0] as Record<string, unknown>);
		entries["world.yaml"] = strToU8(stringifyYaml(world));
		expect(() =>
			importStoryPack(target, zipSync(entries), {
				imagesMediaDir: makeTempDir(".tmp-pack-rollback-dst-"),
			}),
		).toThrow(/UNIQUE/);
		expect(target.getMediaBlob(blob.id)).toBeNull();
		expect(
			existsSync(
				join(
					dirname(path),
					"media",
					"blobs",
					blob.sha256.slice(0, 2),
					blob.sha256,
				),
			),
		).toBe(false);
	});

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
			expect(readLedger(targetStore, headId)).toMatchObject({
				scene: { location: "二楼临街雅间" },
			});
		}
		const altSister = importedNodes.find((n) => n.raw === "店里只有炉火微明。");
		expect(altSister).toBeDefined();
		if (altSister) {
			expect(readLedger(targetStore, altSister.id)).toMatchObject({
				scene: { location: "大堂火塘旁" },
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
		sqliteVec.load(broken);
		applyMigrations(broken);
		broken.exec("DROP TRIGGER nodes_immutable");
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

	it("导入重建 traces 时深度重映射 JSON 内部 nodeId/storyId/parentNodeId 及上下文引用，消除导回后读取 Trace 报错", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-pack-trace-src-");
		const dstMediaDir = makeTempDir(".tmp-pack-trace-dst-");

		sourceStore.createStory({ id: "s-trace", title: "沈砚" });
		const nUser = sourceStore.appendNode({
			id: "n-u1",
			storyId: "s-trace",
			parentId: null,
			role: "user",
			raw: "推开客栈木门。",
		});
		const nAssistant = sourceStore.appendNode({
			id: "n-a1",
			storyId: "s-trace",
			parentId: nUser.id,
			role: "assistant",
			raw: "沈砚抬眼看来。",
		});
		const entity = sourceStore.upsertEntity({
			id: "ent-shen",
			storyId: "s-trace",
			kind: "character",
			name: "沈砚",
			description: "掌柜",
			source: "manual",
		});
		const [lore] = sourceStore.insertLoreEntries([
			{
				storyId: "s-trace",
				entityId: entity.id,
				name: "客栈规矩",
				content: "夜半不接客。",
				constant: true,
				keywords: ["规矩"],
				source: "manual:rule-1",
			},
		]);
		expect(lore).toBeDefined();

		sourceStore.saveTurnTrace({
			storyId: "s-trace",
			nodeId: nAssistant.id,
			parentNodeId: nUser.id,
			templateId: "default",
			turnMode: "fast",
			profile: "native",
			createdAt: "2026-12-06T00:00:00.000Z",
			context: {
				budgetTokens: 4000,
				totalTokens: 200,
				entries: [
					{
						segmentId: "history",
						kind: "slot",
						slot: "history",
						source: "历史",
						priority: 1,
						tokens: 100,
						status: "included",
						items: [
							{
								label: "F1",
								tokens: 30,
								source: { kind: "floor", nodeId: nUser.id, floorNo: 1 },
							},
							{
								label: "客栈规矩",
								tokens: 20,
								source: {
									kind: "lore",
									id: lore?.id ?? "lore-1",
									name: "客栈规矩",
								},
							},
							{
								label: "沈砚",
								tokens: 20,
								source: { kind: "wiki", id: entity.id, name: "沈砚" },
							},
						],
						retrieval: {
							routes: [],
							hits: [],
							injectedNodeIds: [nUser.id],
							injected: [
								{
									nodeId: nUser.id,
									kind: "event",
									scope: "floor",
									parentOrdinal: null,
								},
							],
						},
					},
				],
			},
			llm: {
				role: "writer",
				model: "mock-model",
				channel: "mock",
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: {
					promptTokens: 200,
					completionTokens: 50,
					totalTokens: 250,
					cachedTokens: 0,
					reasoningTokens: 0,
				},
				attempts: 1,
				rounds: 1,
				cached: false,
			},
			tools: {
				transport: "native",
				rounds: 0,
				maxRounds: 3,
				capped: false,
				calls: [],
				rejected: [],
			},
			structured: {
				mode: "text-tags",
				acceptedStateUpdates: 0,
				acceptedNotes: 0,
				issues: [],
			},
			timing: { firstTokenMs: 120, durationMs: 300 },
			deep: null,
			run: null,
		});

		const exported = exportStoryPack(sourceStore, "s-trace", {
			imagesMediaDir: srcMediaDir,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
		});

		expect(imported.headNodeId).not.toBeNull();
		const newAssistantId = imported.headNodeId as string;
		const newAssistantNode = targetStore.getNode(newAssistantId);
		expect(newAssistantNode?.parentId).not.toBeNull();
		const newUserId = newAssistantNode?.parentId as string;

		// 关键验证：getTurnTrace 不再抛「Trace 记录与楼层不一致」
		const remappedTrace = targetStore.getTurnTrace(newAssistantId);
		expect(remappedTrace).not.toBeNull();
		expect(remappedTrace?.storyId).toBe(imported.storyId);
		expect(remappedTrace?.nodeId).toBe(newAssistantId);
		expect(remappedTrace?.parentNodeId).toBe(newUserId);

		const entry = remappedTrace?.context.entries[0];
		expect(entry?.items?.[0]?.source).toEqual({
			kind: "floor",
			nodeId: newUserId,
			floorNo: 1,
		});
		const targetLore = targetStore.listLoreEntries(imported.storyId)[0];
		const targetEntity = targetStore.listEntities(imported.storyId)[0];
		expect(entry?.items?.[1]?.source).toEqual({
			kind: "lore",
			id: targetLore?.id,
			name: "客栈规矩",
		});
		expect(entry?.items?.[2]?.source).toEqual({
			kind: "wiki",
			id: targetEntity?.id,
			name: "沈砚",
		});
		expect(entry?.retrieval?.injectedNodeIds).toEqual([newUserId]);
		expect(entry?.retrieval?.injected?.[0]?.nodeId).toBe(newUserId);
	});

	it("故事包完整往返导演规划树、章末清点、插件安装记录、绑定预设与兼容旧版缺省文件包", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-pack-ext-src-");
		const dstMediaDir = makeTempDir(".tmp-pack-ext-dst-");

		// 目标库已有独立默认预设，验证导入故事包不会撞默认唯一索引也不会劫持目标库默认预设
		const targetDefaultPreset = targetStore.createWritingPreset({
			id: "preset-target-default",
			name: "目标库默认预设",
			rawJson: JSON.stringify({ prompts: [] }),
			isDefault: true,
		});

		const boundPreset = sourceStore.createWritingPreset({
			id: "preset-bound-1",
			name: "江湖长篇预设",
			rawJson: JSON.stringify({
				temperature: 0.7,
				prompts: [{ identifier: "main", name: "主提示", content: "古风文笔" }],
			}),
			isDefault: true,
		});

		sourceStore.createStory({ id: "s-full", title: "完整快照测试" });
		sourceStore.setStoryValue(
			"s-full",
			"writing.preset_library_id",
			boundPreset.id,
		);
		const n1 = sourceStore.appendNode({
			id: "n-1",
			storyId: "s-full",
			parentId: null,
			role: "user",
			raw: "起程。",
		});
		const n2 = sourceStore.appendNode({
			id: "n-2",
			storyId: "s-full",
			parentId: n1.id,
			role: "assistant",
			raw: "第一章落幕。",
		});
		sourceStore.replaceDirectorPlan(
			"s-full",
			{
				arcs: [
					{
						id: "arc-1",
						title: "雾港迷案",
						throughLine: "查明走私账本下落",
						difficulty: 0.6,
						redLines: ["不提前揭晓真凶"],
						sequences: [
							{
								id: "seq-1",
								title: "雨夜码头",
								beats: [
									{
										id: "beat-1",
										goal: "拿到半截账单",
										entrySigns: ["船铃响起"],
										fitPoints: ["账房伙计露出破绽"],
									},
								],
							},
						],
					},
				],
			},
			"player",
		);
		sourceStore.saveDirectorBeatState({
			storyId: "s-full",
			nodeId: n2.id,
			beatId: "beat-1",
			completed: true,
		});
		sourceStore.saveDirectorLines({
			storyId: "s-full",
			nodeId: n2.id,
			diffs: [
				{
					action: "set",
					line: {
						id: "line-ledger",
						kind: "main",
						who: "林雪",
						want: "查出走私账本下落",
						obstacle: "码头已被封锁",
						countdown: 5,
						preparations: [],
						mustInterrupt: false,
					},
				},
				{
					action: "set",
					line: {
						id: "line-ally",
						kind: "relationship",
						who: "苏晚",
						want: "保住客栈不被查封",
						obstacle: "巡检司步步紧逼",
						countdown: 4,
						preparations: [],
						mustInterrupt: false,
					},
				},
			],
		});
		sourceStore.saveDirectorChapterReview({
			storyId: "s-full",
			nodeId: n2.id,
			payload: {
				promises: [],
				focus: ["line-ledger", "line-ally"],
			},
		});
		sourceStore.saveCodePluginInstallation({
			name: "custom-plugin-demo",
			version: "1.0.0",
			manifest: {
				format: "dramaticer.plugin",
				formatVersion: 1,
				name: "custom-plugin-demo",
				version: "1.0.0",
				kind: "skill",
				payload: {
					name: "自定义技能",
					description: "故事包安装记录往返测试",
					content: "保持叙述简洁。",
				},
			},
			grantedPermissions: [],
			source: { kind: "npm", spec: "custom-plugin-demo@1.0.0" },
			installedAt: "2026-12-06T00:00:00.000Z",
		});

		// 验证遗留 3 表（story_director_bits / story_director_bit_judgments / world_wiki_revisions）在表存在时也能完整往返与重映射
		const legacyTablesSql = `
			CREATE TABLE IF NOT EXISTS story_director_bits (
				story_id TEXT NOT NULL,
				bit_id TEXT NOT NULL,
				payload TEXT NOT NULL,
				source TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (story_id, bit_id)
			) STRICT;
			CREATE TABLE IF NOT EXISTS story_director_bit_judgments (
				node_id TEXT PRIMARY KEY,
				story_id TEXT NOT NULL,
				fingerprint TEXT NOT NULL,
				judgments TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS world_wiki_revisions (
				id INTEGER PRIMARY KEY,
				story_id TEXT NOT NULL,
				entity_id TEXT NOT NULL,
				node_id TEXT NOT NULL,
				text TEXT NOT NULL,
				story_time_start TEXT,
				story_time_end TEXT,
				source TEXT NOT NULL,
				created_at TEXT NOT NULL
			) STRICT;
		`;
		sourceStore.extensionDb.exec(legacyTablesSql);
		targetStore.extensionDb.exec(legacyTablesSql);
		const entLegacy = sourceStore.upsertEntity({
			id: "ent-wiki-1",
			storyId: "s-full",
			kind: "character",
			name: "陈掌柜",
			description: "码头账房",
			source: "manual",
		});
		sourceStore.extensionDb
			.prepare(
				"INSERT INTO story_director_bits (story_id, bit_id, payload, source, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.run(
				"s-full",
				"bit-1",
				'{"title":"夜探"}',
				"import",
				"2026-12-06T00:00:00.000Z",
			);
		sourceStore.extensionDb
			.prepare(
				"INSERT INTO story_director_bit_judgments (node_id, story_id, fingerprint, judgments, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.run(
				n2.id,
				"s-full",
				"fp-1",
				'{"bit-1":true}',
				"2026-12-06T00:00:00.000Z",
			);
		sourceStore.extensionDb
			.prepare(
				"INSERT INTO world_wiki_revisions (story_id, entity_id, node_id, text, story_time_start, story_time_end, source, created_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)",
			)
			.run(
				"s-full",
				entLegacy.id,
				n2.id,
				"陈掌柜在雨夜藏匿了半本账册。",
				"model",
				"2026-12-06T00:00:00.000Z",
			);

		const exported = exportStoryPack(sourceStore, "s-full", {
			imagesMediaDir: srcMediaDir,
		});
		const entries = readBackupArchive(exported.zipBytes);
		expect(entries["direction-plan.yaml"]).toBeDefined();

		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
		});
		const newHeadId = imported.headNodeId as string;

		// 导演规划树 + beat 状态 + 章末清点 + 3 张遗留表完整还原与 ID 重映射
		const plan = targetStore.listDirectorPlanEntries(imported.storyId);
		expect(plan.arcs).toHaveLength(1);
		expect(plan.arcs[0]?.title).toBe("雾港迷案");
		expect(plan.sequences).toHaveLength(1);
		expect(plan.beats[0]?.id).toBe("beat-1");
		const beatState = targetStore.getDirectorBeatState(newHeadId);
		expect(beatState?.beatId).toBe("beat-1");
		expect(beatState?.completed).toBe(true);
		const reviews = targetStore.listDirectorChapterReviewsAlongPath(newHeadId);
		expect(reviews).toHaveLength(1);
		expect(reviews[0]?.payload.focus).toEqual(["line-ledger", "line-ally"]);

		const importedBits = targetStore.extensionDb
			.prepare("SELECT bit_id FROM story_director_bits WHERE story_id = ?")
			.all(imported.storyId) as { readonly bit_id: string }[];
		expect(importedBits.map((r) => r.bit_id)).toEqual(["bit-1"]);
		const importedJudgments = targetStore.extensionDb
			.prepare(
				"SELECT node_id, fingerprint FROM story_director_bit_judgments WHERE story_id = ?",
			)
			.all(imported.storyId) as {
			readonly node_id: string;
			readonly fingerprint: string;
		}[];
		expect(importedJudgments).toEqual([
			{ node_id: newHeadId, fingerprint: "fp-1" },
		]);
		const importedEnt = targetStore
			.listEntities(imported.storyId)
			.find((e) => e.name === "陈掌柜");
		const importedWikiRevs = targetStore.extensionDb
			.prepare(
				"SELECT entity_id, node_id, text FROM world_wiki_revisions WHERE story_id = ?",
			)
			.all(imported.storyId) as {
			readonly entity_id: string;
			readonly node_id: string;
			readonly text: string;
		}[];
		expect(importedWikiRevs).toEqual([
			{
				entity_id: importedEnt?.id,
				node_id: newHeadId,
				text: "陈掌柜在雨夜藏匿了半本账册。",
			},
		]);

		// 插件安装记录 + 绑定预设自包含还原且不劫持目标库默认预设
		expect(
			targetStore.getCodePluginInstallation("custom-plugin-demo")?.version,
		).toBe("1.0.0");
		const restoredPreset = targetStore.getWritingPreset(boundPreset.id);
		expect(restoredPreset?.name).toBe("江湖长篇预设");
		expect(restoredPreset?.isDefault).toBe(false);
		expect(targetStore.getDefaultWritingPreset()?.id).toBe(
			targetDefaultPreset.id,
		);

		// 旧版 .dramaticer.zip（不含 direction-plan.yaml 等新文件）100% 向后兼容
		const legacyEntries: Record<string, Uint8Array> = {};
		for (const [k, v] of Object.entries(entries)) {
			if (k === "direction-plan.yaml") continue;
			legacyEntries[k] = v;
		}
		const legacyZip = zipSync(legacyEntries);
		const legacyImported = importStoryPack(targetStore, legacyZip, {
			imagesMediaDir: dstMediaDir,
			titleOverride: "旧包兼容验证",
		});
		expect(legacyImported.title).toBe("旧包兼容验证");
		expect(
			targetStore.listDirectorPlanEntries(legacyImported.storyId).arcs,
		).toEqual([]);
	});

	it("含真实 opening_packs 与 opening_candidates 的故事 .dramaticer.zip 往返零报错且兼容旧快照缺 story_id 条目", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir("tmp-open-zip-src-");
		const dstMediaDir = makeTempDir("tmp-open-zip-dst-");

		sourceStore.createStory({ id: "s-open-zip", title: "开场候选往返" });
		const n1 = sourceStore.appendNode({
			storyId: "s-open-zip",
			parentId: null,
			role: "assistant",
			raw: "雨夜钟楼。",
		});
		const n2 = sourceStore.appendNode({
			storyId: "s-open-zip",
			parentId: n1.id,
			role: "user",
			raw: "走上石阶。",
		});
		sourceStore.setHead("s-open-zip", n2.id);

		sourceStore.saveOpeningPack({
			storyId: "s-open-zip",
			payload: { summary: "开局提要", tone: "悬疑" },
			inputHash: "hash-open-zip-1",
			sourceNodeId: n1.id,
			createdAt: "2026-12-06T12:10:00.000Z",
		});
		const srcCandidates = sourceStore.appendOpeningCandidates({
			storyId: "s-open-zip",
			raws: ["开场一：石阶湿滑。", "开场二：提灯摇曳。"],
			createdAt: "2026-12-06T12:11:00.000Z",
		});

		const exported = exportStoryPack(sourceStore, "s-open-zip", {
			imagesMediaDir: srcMediaDir,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
		});

		const importedPath = targetStore.getPathToHead(imported.storyId);
		expect(importedPath).toHaveLength(2);
		const newN1Id = importedPath[0]?.id;
		expect(newN1Id).toBeDefined();
		expect(newN1Id).not.toBe(n1.id);

		const restoredPack = targetStore.getOpeningPack(imported.storyId);
		expect(restoredPack).not.toBeNull();
		expect(restoredPack?.payload).toEqual({
			summary: "开局提要",
			tone: "悬疑",
		});
		expect(restoredPack?.inputHash).toBe("hash-open-zip-1");
		expect(restoredPack?.sourceNodeId).toBe(newN1Id);

		const restoredCands = targetStore.listOpeningCandidates(imported.storyId);
		expect(restoredCands.map((c) => [c.ordinal, c.raw, c.status])).toEqual([
			[0, "开场一：石阶湿滑。", "pending"],
			[1, "开场二：提灯摇曳。", "pending"],
		]);
		expect(restoredCands[0]?.id).not.toBe(srcCandidates[0]?.id);
		expect(restoredCands[0]?.storyId).toBe(imported.storyId);

		// 向下兼容：旧导出里 opening_packs 含多余 id、opening_candidates 缺 story_id 仅含旧 pack_id
		const rawSnap = sourceStore.readStoryPackSnapshot("s-open-zip");
		const compatNodeIdMap = new Map<string, string>(
			rawSnap.nodes.map((node) => [
				String(node.id),
				`compat-${String(node.id)}`,
			]),
		);
		const compatEntityIdMap = new Map<string, string>();
		const compatImported = targetStore.importStoryPackSnapshot(
			{
				...rawSnap,
				openingPacks: [
					{
						id: "legacy-pack-id",
						story_id: "s-open-zip",
						payload: JSON.stringify({ summary: "旧格式开局包" }),
						input_hash: "legacy-hash",
						source_node_id: null,
						created_at: "2026-12-01T00:00:00.000Z",
					},
				],
				openingCandidates: [
					{
						id: "legacy-cand-id",
						pack_id: "legacy-pack-id",
						ordinal: 0,
						raw: "旧导出缺 story_id 候选开场。",
						status: "chosen",
						created_at: "2026-12-01T00:00:01.000Z",
					},
				],
			},
			{
				titleOverride: "旧导出开场兼容",
				nodeIdMap: compatNodeIdMap,
				entityIdMap: compatEntityIdMap,
			},
		);
		expect(targetStore.getOpeningPack(compatImported.storyId)?.payload).toEqual(
			{ summary: "旧格式开局包" },
		);
		expect(
			targetStore
				.listOpeningCandidates(compatImported.storyId)
				.map((c) => [c.ordinal, c.raw, c.status]),
		).toEqual([[0, "旧导出缺 story_id 候选开场。", "chosen"]]);
	});
});
