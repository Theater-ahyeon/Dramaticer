import { describe, expect, it } from "vitest";

const IMAGE_ORGANIZER_JOB_KIND = "image_organize";
import {
	CORDIS_PLUGIN_CATALOG,
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	LATEST_SCHEMA_VERSION,
	type LlmClient,
	type LlmResult,
	type LlmStreamingClient,
	PLAN_PREPARE_JOB_KIND,
	SCENE_JOB_KIND,
	SETTLE_JOB_KIND,
	STORY_PLUGIN_PROFILES,
	StoryPluginAssembler,
	createDefaultContextTemplate,
	createEventStream,
	drainBackgroundJobs,
	getLoreMigrationStatus,
	migrateLoreEntriesToNative,
	readLoreRevision,
	readPluginsScopeRevision,
	readStoryBackgroundSwitches,
	readStoryPluginScopeState,
	readWritingEntries,
	readWritingRevision,
	resolveStoryPluginSet,
	runChatTurn,
	updateStoryPluginScope,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("Cordis L0 插件元数据、互斥矩阵与 4 套预设档案", () => {
	it("完整登记 13 个正交粗粒度插件与 4 套档案，卸载默认 retain 且 schema 升级至 v99", () => {
		expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
		expect(CORDIS_PLUGIN_CATALOG).toHaveLength(13);
		expect(CORDIS_PLUGIN_CATALOG.map((item) => item.id)).toEqual([
			"native.world-codex",
			"native.memory-scene",
			"native.narrative-craft",
			"native.living-world",
			"native.stage-panel",
			"native.visual-stage",
			"native.plan-mode",
			"native.canon",
			"compat.st-importer",
			"compat.st-worldbook",
			"compat.st-preset",
			"compat.st-mvu",
			"compat.st-card-sandbox",
		]);
		for (const plugin of CORDIS_PLUGIN_CATALOG) {
			expect(plugin.uninstallPolicy).toBe("retain");
		}
		const importer = CORDIS_PLUGIN_CATALOG.find(
			(item) => item.id === "compat.st-importer",
		);
		expect(importer?.scope).toBe("global");
		expect(importer?.defaultEnabled).toBe(true);

		expect(STORY_PLUGIN_PROFILES.map((item) => item.id)).toEqual([
			"next-gen-native",
			"native-brain-card-ui",
			"minimalist-pure-write",
			"full-st-verbatim",
		]);
		expect(DEFAULT_STORY_PLUGIN_PROFILE_ID).toBe("next-gen-native");

		for (const profile of STORY_PLUGIN_PROFILES) {
			const resolved = resolveStoryPluginSet(
				CORDIS_PLUGIN_CATALOG,
				{},
				{
					profileId: profile.id,
				},
			);
			expect(resolved.ok).toBe(true);
			expect(resolved.profileId).toBe(profile.id);
		}
	});

	it("默认组合开启次世代原生能力并关闭单故事 ST 扩展、视觉与实验规划", () => {
		const resolved = resolveStoryPluginSet(CORDIS_PLUGIN_CATALOG);
		expect(resolved.ok).toBe(true);
		expect(resolved.switches["native.world-codex"]).toBe(true);
		expect(resolved.switches["native.memory-scene"]).toBe(true);
		expect(resolved.switches["native.narrative-craft"]).toBe(true);
		expect(resolved.switches["native.living-world"]).toBe(true);
		expect(resolved.switches["native.stage-panel"]).toBe(true);
		expect(resolved.switches["native.visual-stage"]).toBe(false);
		expect(resolved.switches["native.plan-mode"]).toBe(false);
		expect(resolved.switches["native.canon"]).toBe(true);
		expect(resolved.switches["compat.st-importer"]).toBe(true);
		expect(resolved.switches["compat.st-worldbook"]).toBe(false);
		expect(resolved.switches["compat.st-preset"]).toBe(false);
		expect(resolved.switches["compat.st-mvu"]).toBe(false);
		expect(resolved.switches["compat.st-card-sandbox"]).toBe(false);
	});

	it("同组 exclusive 互斥或显式冲突硬拒绝，并给出中文原因与可执行切换建议", () => {
		const conflict = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			{},
			{
				profileId: "next-gen-native",
				switches: { "compat.st-worldbook": true },
			},
		);
		expect(conflict.ok).toBe(false);
		if (conflict.ok) throw new Error("expected conflict");
		expect(conflict.conflicts.some((c) => c.kind === "exclusive-group")).toBe(
			true,
		);
		expect(conflict.conflicts[0]?.message).toContain("世界知识");
		expect(conflict.suggestions.length).toBeGreaterThanOrEqual(2);
		for (const suggestion of conflict.suggestions) {
			const retried = resolveStoryPluginSet(
				CORDIS_PLUGIN_CATALOG,
				{},
				suggestion.patch,
			);
			expect(retried.ok).toBe(true);
		}
	});

	it("未满足 requires 前置依赖时硬拒绝并给出补全/关闭建议", () => {
		const catalog = [
			...CORDIS_PLUGIN_CATALOG,
			{
				id: "community.codex-helper",
				title: "图谱助手",
				description: "依赖双速记忆的实验扩展",
				origin: "community" as const,
				scope: "story" as const,
				capabilityGroup: "canon" as const,
				exclusivity: "additive" as const,
				requires: ["native.memory-scene"],
				defaultEnabled: false,
				uninstallPolicy: "retain" as const,
			},
		];
		const conflict = resolveStoryPluginSet(
			catalog,
			{},
			{
				profileId: "full-st-verbatim",
				switches: { "community.codex-helper": true },
			},
		);
		expect(conflict.ok).toBe(false);
		if (conflict.ok) throw new Error("expected missing requirement");
		expect(conflict.conflicts[0]?.kind).toBe("missing-requirement");
		expect(conflict.conflicts[0]?.message).toContain("双速记忆与结算");
		const enableReq = conflict.suggestions.find((item) =>
			item.id.startsWith("enable-req:"),
		);
		expect(enableReq).toBeDefined();
		if (enableReq) {
			const fixed = resolveStoryPluginSet(catalog, {}, enableReq.patch);
			expect(fixed.ok).toBe(true);
		}
	});
});

describe("story_kv 原子热重载与 lore_entries 一键拆包", () => {
	it("updateStoryPluginScope 在同步事务内写覆写并双递增 plugins.scope_revision 与 writing_revision", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "故事一" });

		expect(readPluginsScopeRevision(store, "s1")).toBe(0);
		const initialWritingRev = readWritingRevision(store, "s1");

		const res = updateStoryPluginScope(store, "s1", {
			switches: { "native.visual-stage": true },
		});
		expect(res.ok).toBe(true);
		expect(readPluginsScopeRevision(store, "s1")).toBe(1);
		expect(readWritingRevision(store, "s1")).toBe(initialWritingRev + 1);
		expect(
			readStoryPluginScopeState(store, "s1").resolved.switches[
				"native.visual-stage"
			],
		).toBe(true);

		// 冲突时拒绝写入，且不递增任何版本号
		const failed = updateStoryPluginScope(store, "s1", {
			switches: { "compat.st-worldbook": true },
		});
		expect(failed.ok).toBe(false);
		expect(readPluginsScopeRevision(store, "s1")).toBe(1);
		expect(readWritingRevision(store, "s1")).toBe(initialWritingRev + 1);
	});

	it("migrateLoreEntriesToNative 幂等拆包且防重复注入，不改动 schema 版本", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "设定迁移" });

		store.insertLoreEntries([
			{
				id: "l-entity",
				storyId: "s1",
				name: "沈青",
				content: "银霜门三弟子，袖藏寒刃。",
				constant: false,
				keywords: ["沈青", "寒刃"],
				source: "lore-entity",
			},
			{
				id: "l-writing",
				storyId: "s1",
				name: "文风约束",
				content: "保持冷静简练的第三人称描写。",
				constant: true,
				keywords: [],
				source: "lore-writing",
			},
			{
				id: "l-axiom",
				storyId: "s1",
				name: "灵脉铁律",
				content: "子夜时分山门灵脉封禁。",
				constant: true,
				keywords: ["灵脉"],
				source: "lore-axiom",
			},
			{
				id: "l-residue",
				storyId: "s1",
				name: "旧插件占位符",
				content: "legacy status wrapper",
				constant: true,
				keywords: [],
				source: "lore-residue",
			},
		]);
		store.saveImportAuditEntries("s1", [
			{
				source: "lore-entity",
				title: "沈青",
				content: "银霜门三弟子，袖藏寒刃。",
				matches: [{ kind: "entity", rules: ["r-entity"] }],
				rulePrimary: "entity",
				constant: false,
			},
			{
				source: "lore-writing",
				title: "文风约束",
				content: "保持冷静简练的第三人称描写。",
				matches: [{ kind: "writing", rules: ["r-writing"] }],
				rulePrimary: "writing",
				constant: true,
			},
			{
				source: "lore-axiom",
				title: "灵脉铁律",
				content: "子夜时分山门灵脉封禁。",
				matches: [{ kind: "common", rules: ["r-common"] }],
				rulePrimary: "common",
				constant: true,
			},
			{
				source: "lore-residue",
				title: "旧插件占位符",
				content: "legacy status wrapper",
				matches: [{ kind: "plugin-residue", rules: ["r-residue"] }],
				rulePrimary: "plugin-residue",
				constant: true,
			},
		]);

		const beforeStatus = getLoreMigrationStatus(store, "s1");
		expect(beforeStatus.totalCount).toBe(4);
		expect(beforeStatus.pendingCount).toBe(4);

		const loreRevBefore = readLoreRevision(store, "s1");
		const writingRevBefore = readWritingRevision(store, "s1");

		const first = migrateLoreEntriesToNative(
			store,
			"s1",
			"2026-12-04T00:00:00Z",
		);
		expect(first.migratedNow).toBe(4);
		expect(first.entitiesUpserted).toBe(1);
		expect(first.writingEntriesAdded).toBe(1);
		expect(first.axiomsStaged).toBe(1);
		expect(first.skippedEntries).toBe(1);
		expect(first.status.pendingCount).toBe(0);
		expect(first.status.migratedCount).toBe(4);

		expect(readLoreRevision(store, "s1")).toBe(loreRevBefore + 1);
		expect(readWritingRevision(store, "s1")).toBe(writingRevBefore + 1);
		expect(store.listEntities("s1").some((item) => item.name === "沈青")).toBe(
			true,
		);
		expect(
			readWritingEntries(store, "s1").some((item) => item.name === "文风约束"),
		).toBe(true);
		expect(store.listWorldAxioms("s1").map((item) => item.title)).toEqual([
			"灵脉铁律",
		]);

		// 二次运行严格幂等，不重复写入
		const second = migrateLoreEntriesToNative(store, "s1");
		expect(second.migratedNow).toBe(0);
		expect(second.alreadyMigrated).toBe(4);
		expect(store.listWorldAxioms("s1")).toHaveLength(1);
		expect(readWritingEntries(store, "s1")).toHaveLength(1);
	});

	it("migrateLoreEntriesToNative 对非 constant 词条与超出软上限条目保持幂等且不无限递增版本", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-idem", title: "关键词条目幂等" });
		store.insertLoreEntries([
			{
				id: "l-const",
				storyId: "s-idem",
				name: "潮汐戒律",
				content: "子夜潮位封港。",
				constant: true,
				keywords: [],
				source: "lore-const",
			},
			{
				id: "l-kw",
				storyId: "s-idem",
				name: "旧铜钥匙",
				content: "钟楼夹层里藏着一把旧铜钥匙。",
				constant: false,
				keywords: ["铜钥匙"],
				source: "lore-kw",
			},
		]);

		const first = migrateLoreEntriesToNative(store, "s-idem");
		expect(first.migratedNow).toBe(1);
		expect(first.axiomsStaged).toBe(1);
		expect(first.status).toEqual(getLoreMigrationStatus(store, "s-idem"));
		expect(first.status.migratedCount).toBe(1);
		expect(first.status.pendingCount).toBe(1);

		const loreRevAfterFirst = readLoreRevision(store, "s-idem");
		const writingRevAfterFirst = readWritingRevision(store, "s-idem");

		const second = migrateLoreEntriesToNative(store, "s-idem");
		expect(second.migratedNow).toBe(0);
		expect(second.alreadyMigrated).toBe(1);
		expect(second.status).toEqual(getLoreMigrationStatus(store, "s-idem"));
		expect(readLoreRevision(store, "s-idem")).toBe(loreRevAfterFirst);
		expect(readWritingRevision(store, "s-idem")).toBe(writingRevAfterFirst);
	});

	it("StoryPluginAssembler 按故事裁剪后台任务与世界公理槽位，并能干净 dispose()", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "装配测试" });
		store.insertLoreEntries([
			{
				id: "l1",
				storyId: "s1",
				name: "潮汐戒律",
				content: "满潮时港口封锁。",
				constant: true,
				keywords: [],
				source: "axiom-1",
			},
		]);
		store.saveImportAuditEntries("s1", [
			{
				source: "axiom-1",
				title: "潮汐戒律",
				content: "满潮时港口封锁。",
				matches: [{ kind: "common", rules: ["r1"] }],
				rulePrimary: "common",
				constant: true,
			},
		]);
		migrateLoreEntriesToNative(store, "s1");

		const assembler = new StoryPluginAssembler();
		const scopeDefault = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守港人。",
		});
		expect(scopeDefault.backgroundRegistry.has(SETTLE_JOB_KIND)).toBe(true);
		expect(scopeDefault.backgroundRegistry.has(SCENE_JOB_KIND)).toBe(true);
		expect(scopeDefault.backgroundRegistry.has(IMAGE_ORGANIZER_JOB_KIND)).toBe(
			false,
		);
		expect(scopeDefault.backgroundRegistry.has(PLAN_PREPARE_JOB_KIND)).toBe(
			false,
		);
		expect(scopeDefault.providers.lore_constant).toBeDefined();
		expect(scopeDefault.providers.state).toBeUndefined();
		expect(scopeDefault.providers.scene).toBeUndefined();
		expect(scopeDefault.providers.profile).toBeUndefined();
		expect(scopeDefault.providers.reunion).toBeUndefined();
		expect(scopeDefault.providers.scene_card).toBeUndefined();
		expect(scopeDefault.providers.blueprint).toBeUndefined();
		await scopeDefault.dispose();

		// 手动开启实验插件 native.plan-mode 后，plan_prepare 才会装配
		updateStoryPluginScope(store, "s1", {
			switches: { "native.plan-mode": true },
		});
		const scopeWithPlan = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守港人。",
		});
		expect(scopeWithPlan.backgroundRegistry.has(PLAN_PREPARE_JOB_KIND)).toBe(
			true,
		);
		await scopeWithPlan.dispose();

		// 切到 minimalist-pure-write 后再装配，记忆与世界图谱任务停用，lore_entries / world_axioms 仍保留
		updateStoryPluginScope(store, "s1", {
			profileId: "minimalist-pure-write",
		});
		const scopeMinimal = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: "你是守港人。",
		});
		expect(scopeMinimal.backgroundRegistry.has(SETTLE_JOB_KIND)).toBe(false);
		expect(scopeMinimal.backgroundRegistry.has(SCENE_JOB_KIND)).toBe(false);
		expect(store.listWorldAxioms("s1")).toHaveLength(1);
		await scopeMinimal.dispose();
	});

	it("全原生 next-gen-native 端到端回合 + 后台排空零 ST 依赖，且互斥/叠加矩阵符合契约", async () => {
		// 互斥组（world-knowledge）硬拒绝，可叠加组（compat.st-card-sandbox / compat.st-mvu / compat.st-preset）允许与原生共存
		const exclusiveConflict = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			{},
			{
				profileId: "next-gen-native",
				switches: { "compat.st-worldbook": true },
			},
		);
		expect(exclusiveConflict.ok).toBe(false);
		if (!exclusiveConflict.ok) {
			expect(
				exclusiveConflict.conflicts.some(
					(c) =>
						c.kind === "exclusive-group" &&
						c.pluginIds.includes("native.world-codex") &&
						c.pluginIds.includes("compat.st-worldbook"),
				),
			).toBe(true);
		}
		const additiveOk = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			{},
			{
				profileId: "next-gen-native",
				switches: { "compat.st-card-sandbox": true, "compat.st-mvu": true },
			},
		);
		expect(additiveOk.ok).toBe(true);

		const { store } = openTempStore();
		store.createStory({ id: "s-native-e2e", title: "纯原生端到端" });
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s-native-e2e",
			characterPrompt: "你是旧港守灯人。",
			persona: "沉静的旅人。",
		});
		try {
			expect(scope.activePluginIds.has("compat.st-worldbook")).toBe(false);
			expect(scope.activePluginIds.has("compat.st-preset")).toBe(false);
			expect(scope.activePluginIds.has("compat.st-mvu")).toBe(false);
			expect(scope.activePluginIds.has("compat.st-card-sandbox")).toBe(false);

			const writerClient: LlmStreamingClient = {
				async complete() {
					throw new Error("unused");
				},
				stream() {
					const text = "港灯在海雾里缓缓转过半圈，照见石阶上的潮痕。";
					return createEventStream(async (emit) => {
						emit({ type: "text_delta", delta: text });
						return {
							text,
							reasoning: "",
							toolCalls: [],
							finishReason: "stop",
							stopReason: "stop",
							model: "native-writer",
							channel: "local",
							usage: {
								promptTokens: 80,
								completionTokens: 20,
								totalTokens: 100,
								reasoningTokens: 0,
								cachedTokens: 0,
							},
							raw: null,
							cached: false,
							attempts: 1,
							rounds: 1,
							truncation: null,
							continuation: { text, reasoning: "" },
						};
					});
				},
			};
			const bgClient: LlmClient = {
				async complete() {
					return {
						text: JSON.stringify({
							beat: "守灯巡夜",
							states: [],
							present: ["守灯人"],
							sceneEnds: false,
							sceneCard: {
								present: [{ who: "守灯人", want: "确认港灯正常" }],
								change: "海雾渐浓",
							},
							options: ["检查灯芯", "下楼查看潮尺"],
							events: [],
							will: [],
						}),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "native-bg",
						channel: "local",
						usage: {
							promptTokens: 60,
							completionTokens: 20,
							totalTokens: 80,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				},
			};

			const turn = await runChatTurn({
				store,
				client: writerClient,
				storyId: "s-native-e2e",
				userText: "我点亮马灯走上石阶。",
				template: createDefaultContextTemplate({
					structuredOutput: "text-tags",
				}),
				providers: scope.providers,
				activePluginIds: scope.activePluginIds,
				budgetTokens: 16_000,
				structuredOutput: "text-tags",
				model: "native-writer",
			});
			expect(turn.node.raw).toContain("港灯在海雾里缓缓转过半圈");

			const drain = await drainBackgroundJobs({
				store,
				registry: scope.backgroundRegistry,
				client: bgClient,
				storyId: "s-native-e2e",
				kinds: ["scene_log"],
				gapSeconds: 20,
				limit: 5,
			});
			expect(
				drain.runs.filter((run) => run.status === "done").length,
			).toBeGreaterThanOrEqual(1);
			expect(store.getSceneLog(turn.node.id)?.beat).toBe("守灯巡夜");
		} finally {
			await scope.dispose();
			store.close();
		}
	});

	it("6 个历史兼容槽位默认按需跳过，仅在当前模板显式引用时懒装配", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-lazy-slots", title: "旧槽位懒挂载" });
		const assembler = new StoryPluginAssembler();

		const defaultScope = await assembler.assemble({
			store,
			storyId: "s-lazy-slots",
			characterPrompt: "你是守灯人。",
		});
		try {
			expect(defaultScope.providers.state).toBeUndefined();
			expect(defaultScope.providers.scene).toBeUndefined();
			expect(defaultScope.providers.profile).toBeUndefined();
			expect(defaultScope.providers.reunion).toBeUndefined();
			expect(defaultScope.providers.scene_card).toBeUndefined();
			expect(defaultScope.providers.blueprint).toBeUndefined();
		} finally {
			await defaultScope.dispose();
		}

		const baseTemplate = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const customTemplate = {
			...baseTemplate,
			id: "custom-with-state",
			segments: [
				...baseTemplate.segments,
				{
					id: "legacy-state-seg",
					kind: "slot" as const,
					slot: "state" as const,
					priority: 50,
				},
			],
		};
		const customScope = await assembler.assemble({
			store,
			storyId: "s-lazy-slots",
			characterPrompt: "你是守灯人。",
			template: customTemplate,
		});
		try {
			expect(customScope.providers.state).toBeDefined();
			expect(customScope.providers.scene).toBeUndefined();
			expect(customScope.providers.profile).toBeUndefined();
			expect(customScope.providers.reunion).toBeUndefined();
			expect(customScope.providers.scene_card).toBeUndefined();
			expect(customScope.providers.blueprint).toBeUndefined();
			const result = await customScope.providers.state?.provide({
				storyId: "s-lazy-slots",
				slot: "state",
				nodeId: null,
				switches: {},
				state: null,
			});
			expect(result === null || typeof result === "object").toBe(true);
		} finally {
			await customScope.dispose();
			store.close();
		}
	});

	it("全局按需默认开关覆盖预设组合默认值，单故事显式覆写仍具最高优先级", () => {
		const withGlobalOn = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			{ "native.visual-stage": true },
			{ profileId: "next-gen-native", switches: {} },
		);
		expect(withGlobalOn.ok).toBe(true);
		expect(withGlobalOn.switches["native.visual-stage"]).toBe(true);

		const withStoryOff = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			{ "native.visual-stage": true },
			{
				profileId: "next-gen-native",
				switches: { "native.visual-stage": false },
			},
		);
		expect(withStoryOff.ok).toBe(true);
		expect(withStoryOff.switches["native.visual-stage"]).toBe(false);
	});
});
