import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseBlocks } from "@dramaticer/core/blocks";
import { describe, expect, it } from "vitest";
import {
	API_ERROR_CODES,
	type BackupStatusView,
	type ChannelUpdateInput,
	type ChannelView,
	type CharacterCardExportDto,
	type CharacterCardImportRequest,
	type CharacterCardListRequest,
	type CharacterCardListResponse,
	type CharacterCardStoriesResponse,
	type DefaultGenerationParamsView,
	type DeleteMediaBlobResponse,
	type GlobalLorebookEntryDto,
	type GlobalLorebookExportDto,
	type GlobalLorebookSimulationRequest,
	type GlobalLorebookSimulationResponse,
	type GlobalRegexExportDto,
	type GlobalRegexReorderRequest,
	type GlobalRegexTestRequest,
	type GlobalRegexTestResponse,
	type HealthView,
	type ImportStoryPackResult,
	type JobsUpdatedPayload,
	type MediaBlobDto,
	type MediaBlobListRequest,
	type MediaBlobListResponse,
	type MediaBlobUploadRequest,
	type PersonaDto,
	type PromptEntryDto,
	type PromptReorderRequest,
	type RerankerProbeResult,
	type RerankerUpdateInput,
	type RerankerView,
	SSE_EVENT_NAMES,
	type SandboxStorageMutationRequest,
	type SandboxStorageSnapshotView,
	type ServerEventPayload,
	type StoryCardUpdateRequest,
	type StoryLorebookLinksView,
	type StoryRegexLinksView,
	type StoryStagePanelsResponse,
	type StoryUpdatedPayload,
	type TurnCompletedPayload,
	toDisplayedBlocks,
} from "../src/index.js";

const distDir = join(import.meta.dirname, "..", "dist");

function collectJavaScript(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (name.endsWith(".js")) out.push(path);
		else if (!name.includes(".")) collectJavaScript(path, out);
	}
	return out;
}

describe("协议常量", () => {
	it("SSE 事件名互不重复且符合 event 命名", () => {
		const names = Object.values(SSE_EVENT_NAMES);
		expect(new Set(names).size).toBe(names.length);
		for (const name of names) {
			expect(name).toMatch(/^[a-z]+\.[a-z]+$/);
		}
	});

	it("错误码互不重复", () => {
		expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
	});
});

describe("显示载荷", () => {
	it("保留块注册表给出的显示策略，不带注册表定义", () => {
		const [block] = toDisplayedBlocks(
			parseBlocks("<旁白>风<备忘>钥匙</备忘></旁白>"),
		);
		expect(block).toMatchObject({
			kind: "block",
			name: "旁白",
			complete: true,
			raw: "风钥匙",
			display: { kind: "native", component: "narration" },
		});
		expect(block).not.toHaveProperty("type");
		if (block?.kind !== "block") throw new Error("没有解析出块");
		expect(block.content[1]).toMatchObject({
			kind: "block",
			name: "备忘",
			display: { kind: "native", component: "memo" },
		});
	});
});

describe("重排序协议", () => {
	it("配置视图与更新请求只使用环境变量名，测通结果只包含分数", () => {
		const update: RerankerUpdateInput = {
			api: "openai-rerank",
			enabled: true,
			baseUrl: "http://127.0.0.1:8000/v1",
			apiKeyEnv: "RERANK_KEY",
			model: "BAAI/bge-reranker-v2-m3",
			batchSize: 32,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1_000,
			timeoutMs: 30_000,
			maxDocumentChars: 4_000,
		};
		const view: RerankerView = {
			id: "reranker",
			...update,
			apiKeySet: true,
		};
		const result: RerankerProbeResult = {
			target: "reranker",
			model: view.model,
			scores: [{ index: 0, score: 0.9 }],
		};
		expect(JSON.parse(JSON.stringify({ view, update, result }))).toEqual({
			view,
			update,
			result,
		});
		expect(JSON.stringify(view)).not.toContain('"apiKey":');
	});
});

describe("Wave 1A 资产与预设协议", () => {
	it("完整构造角色卡、世界书、正则、故事绑定与预设视图", () => {
		const card = {
			id: "card-1",
			name: "旅人",
			avatarMediaId: null,
			format: "dramaticer" as const,
			payloadJson: "{}",
			tags: ["奇幻"],
			folder: "主角",
			favorite: true,
			creatorNotes: "测试卡片",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};
		const cardListRequest: CharacterCardListRequest = {
			search: "旅人",
			tags: ["奇幻"],
			folder: "主角",
			favorite: true,
			format: "dramaticer",
			sortBy: "updatedAt",
			sortOrder: "desc",
			offset: 0,
			limit: 20,
		};
		const cardList: CharacterCardListResponse = { cards: [card], total: 1 };
		const cardStories: CharacterCardStoriesResponse = {
			cardId: card.id,
			stories: [{ storyId: "story-1", title: "旅途", updatedAt: null }],
		};
		const cardExport: CharacterCardExportDto = {
			version: 1,
			exportedAt: card.createdAt,
			cards: [card],
		};
		const cardImport: CharacterCardImportRequest = { cards: [card] };
		const entry: GlobalLorebookEntryDto = {
			id: "entry-1",
			name: "地点",
			enabled: true,
			keywords: ["港口"],
			secondaryKeywords: [],
			keywordLogic: "any",
			content: "海风",
			position: "before",
			depth: 4,
			role: "system",
			probability: 100,
			scanDepth: null,
			caseSensitive: false,
			wholeWord: false,
			useRecursion: false,
			preventRecursion: true,
			delayScanRecursion: false,
			sticky: null,
			cooldown: 0,
			delay: 0,
			inclusionGroup: null,
			groupWeight: 100,
			priority: 0,
			characterFilter: [],
			vectorized: false,
			ext: {},
		};
		const lorebook = {
			id: "lore-1",
			name: "地理",
			description: "地点",
			entries: [entry],
			ext: {},
			createdAt: card.createdAt,
			updatedAt: card.updatedAt,
		};
		const lorebookExport: GlobalLorebookExportDto = {
			version: 1,
			exportedAt: card.createdAt,
			lorebooks: [lorebook],
		};
		const simulationRequest: GlobalLorebookSimulationRequest = {
			storyId: "story-1",
			text: "抵达港口",
			enabled: true,
		};
		const simulation: GlobalLorebookSimulationResponse = {
			text: simulationRequest.text,
			entries: [
				{
					lorebookId: lorebook.id,
					lorebookName: lorebook.name,
					entryId: entry.id,
					entryName: entry.name,
					applicable: true,
					matched: true,
					skipReason: null,
					content: entry.content,
				},
			],
		};
		const regex = {
			id: "regex-1",
			name: "清理",
			findRegex: "\\\\s+",
			replaceString: " ",
			trimStrings: [],
			placement: ["display"],
			disabled: false,
			displayOnly: true,
			promptOnly: false,
			minDepth: null,
			maxDepth: null,
			macroMode: 0,
			sortOrder: 0,
			updatedAt: card.updatedAt,
		};
		const regexExport: GlobalRegexExportDto = {
			version: 1,
			exportedAt: card.createdAt,
			scripts: [regex],
		};
		const reorder: GlobalRegexReorderRequest = { scriptIds: [regex.id] };
		const regexTest: GlobalRegexTestRequest = {
			text: "待清理",
			scope: "display",
			scriptIds: [regex.id],
		};
		const regexResult: GlobalRegexTestResponse = {
			storyId: "story-1",
			scope: "display",
			regexEnabled: true,
			inputText: regexTest.text,
			finalText: "已清理",
			totalRules: 1,
			executedRules: 1,
			matchedRules: 1,
			errorRules: 0,
			totalDurationMs: 1,
			steps: [],
		};
		const storyCard: StoryCardUpdateRequest = { cardId: card.id };
		const lorebookLinks: StoryLorebookLinksView = {
			storyId: "story-1",
			links: [
				{
					storyId: "story-1",
					lorebookId: lorebook.id,
					enabled: true,
					priority: 10,
					updatedAt: card.updatedAt,
				},
			],
		};
		const regexLinks: StoryRegexLinksView = {
			storyId: "story-1",
			links: [
				{
					storyId: "story-1",
					scriptId: regex.id,
					enabled: true,
					sortOrder: 0,
					updatedAt: card.updatedAt,
				},
			],
		};
		const prompt: PromptEntryDto = {
			id: "prompt-1",
			name: "叙述",
			enabled: true,
			role: "system",
			position: "relative",
			depth: 2,
			order: 0,
			trigger: ["always"],
			injection: { position: "relative", depth: 2, order: 0 },
			content: "保持简洁",
			identifier: null,
			systemPrompt: true,
			marker: false,
			preventsRecursion: false,
			delayUntilRecursion: false,
			sticky: null,
			cooldown: 0,
			delay: 0,
			source: "native",
			ext: {},
		};
		const promptReorder: PromptReorderRequest = { entryIds: [prompt.id] };
		const defaults: DefaultGenerationParamsView = {
			params: {
				temperature: 0.7,
				topP: 0.9,
				topK: 40,
				minP: 0.05,
				topA: 0.1,
				typicalP: 1,
				frequencyPenalty: 0,
				presencePenalty: 0,
				repetitionPenalty: 1,
				stopStrings: [],
				seed: 1,
				logitBias: {},
				maxTokens: 2048,
				thinkingBudgetTokens: 1024,
				promptPostProcessing: "strict",
				assistantPrefill: "",
			},
		};
		const channel: ChannelView = {
			id: "main",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:8000/v1",
			apiKeyEnv: "MAIN_KEY",
			apiKeySet: true,
			apiKeyEnvs: { MAIN_KEY: true, BACKUP_KEY: false },
			headers: { "X-Test": "1" },
			extraBody: { mode: "fast" },
			proxyUrl: null,
			authMode: "bearer",
			requestsPerMinute: 60,
			maxRetries: 2,
			retryBaseDelayMs: 100,
			timeoutMs: 30_000,
		};
		expect(cardList.cards[0]).toBe(card);
		expect(cardStories.stories[0]?.storyId).toBe(lorebookLinks.storyId);
		expect(cardExport.cards[0]?.format).toBe("dramaticer");
		expect(cardImport.cards[0]?.payloadJson).toBe("{}");
		expect(simulation.entries[0]?.matched).toBe(true);
		expect(regexExport.scripts[0]?.sortOrder).toBe(
			reorder.scriptIds.length - 1,
		);
		expect(regexResult.steps).toEqual([]);
		expect(regexTest.scriptIds).toEqual([regex.id]);
		expect(storyCard.cardId).toBe(card.id);
		expect(regexLinks.links[0]?.scriptId).toBe(regex.id);
		expect(promptReorder.entryIds[0]).toBe(prompt.id);
		expect(defaults.params.thinkingBudgetTokens).toBe(1024);
		const channelUpdate: ChannelUpdateInput = {
			api: channel.api,
			baseUrl: channel.baseUrl,
			apiKeyEnv: "MAIN_KEY",
			apiKeyEnvs: ["MAIN_KEY", "BACKUP_KEY"],
			headers: channel.headers,
			extraBody: channel.extraBody,
			proxyUrl: "http://127.0.0.1:8080",
			authMode: channel.authMode,
			requestsPerMinute: 60,
			maxRetries: 2,
			retryBaseDelayMs: 100,
			timeoutMs: 30_000,
		};
		expect(channelUpdate.apiKeyEnvs).toEqual(["MAIN_KEY", "BACKUP_KEY"]);
		expect(JSON.stringify(channelUpdate)).not.toMatch(/"apiKey"\s*:/);
		expect(channel.apiKeyEnvs).toEqual({ MAIN_KEY: true, BACKUP_KEY: false });
		expect(JSON.stringify(channel)).not.toMatch(/"apiKey"\s*:/);
	});
});

describe("媒体与存储协议", () => {
	it("媒体 DTO 不包含内容，上传内容只出现在独立请求中", () => {
		const blob: MediaBlobDto = {
			id: "a".repeat(64),
			sha256: "a".repeat(64),
			mimeType: "image/png",
			byteSize: 3,
			kind: "avatar",
			filename: "avatar.png",
			createdAt: "2026-12-11T00:00:00.000Z",
		};
		const upload: MediaBlobUploadRequest = {
			contentBase64: "AQID",
			mimeType: blob.mimeType,
			kind: blob.kind,
			filename: blob.filename ?? undefined,
		};
		const listRequest: MediaBlobListRequest = { ids: [blob.id] };
		const list: MediaBlobListResponse = { blobs: [blob] };
		const deleted: DeleteMediaBlobResponse = { deleted: true };
		expect(JSON.parse(JSON.stringify(blob))).toEqual(blob);
		expect(JSON.stringify(blob)).not.toContain("content");
		expect(upload.contentBase64).toBe("AQID");
		expect(list.blobs[0]).toBe(blob);
		expect(listRequest.ids).toEqual([blob.id]);
		expect(deleted.deleted).toBe(true);
	});

	it("存储请求与视图保留旧 scope，并可描述楼层和脚本范围", () => {
		const request: SandboxStorageMutationRequest = {
			op: "set",
			scope: "local",
			scopeKind: "script",
			nodeId: "node-1",
			scriptId: "script-1",
			key: "chapter",
			value: "3",
		};
		const view: SandboxStorageSnapshotView = {
			storyId: "story-1",
			quotaBytes: 1024,
			usedBytes: 2,
			local: { chapter: "3" },
			session: {},
			scopeKind: "script",
			nodeId: null,
			scriptId: "script-1",
		};
		expect(request.scope).toBe("local");
		expect(request.scopeKind).toBe("script");
		expect(view.scriptId).toBe("script-1");
	});
});

describe("增量传输协议", () => {
	it("回合完成事件可内联楼层元信息与内容修订号", () => {
		const completed: Pick<TurnCompletedPayload, "floorMeta" | "headRevision"> =
			{
				floorMeta: {
					nodeId: "node-2",
					role: "assistant",
					no: 2,
					slate: null,
					notes: [],
					cost: null,
				},
				headRevision: 12,
			};
		expect(JSON.parse(JSON.stringify(completed))).toEqual(completed);
	});

	it("故事与任务更新事件保留可选修订字段并保持通用载荷兼容", () => {
		const storyUpdated: StoryUpdatedPayload = {
			kind: "story.updated",
			storyId: "story-1",
			at: "2026-12-11T00:00:00.000Z",
			headRevision: 12,
			memoryRevision: 4,
			editRevision: 3,
			activeRunId: "run-1",
		};
		const jobsUpdated: JobsUpdatedPayload = {
			kind: "jobs.updated",
			storyId: "story-1",
			at: storyUpdated.at,
			healthCounts: { pending: 1, running: 2, failed: 0, done: 8 },
		};
		const legacy = {
			kind: "connected",
			at: storyUpdated.at,
		} as const;
		const genericPayloads: ServerEventPayload[] = [
			storyUpdated,
			jobsUpdated,
			legacy,
		];
		expect(JSON.parse(JSON.stringify(genericPayloads))).toEqual(
			genericPayloads,
		);
		expect(storyUpdated.headRevision).toBe(12);
		expect(jobsUpdated.healthCounts?.done).toBe(8);
	});
});

describe("编译产物", () => {
	it.skipIf(!existsSync(distDir))(
		"dist 的 JavaScript 不引用 core 的运行时代码",
		() => {
			const files = collectJavaScript(distDir);
			expect(files.length).toBeGreaterThan(0);
			for (const file of files) {
				const text = readFileSync(file, "utf8");
				expect(text).not.toContain("@dramaticer/core");
			}
		},
	);

	it("Ticket 05 新增协议类型（舞台面板、人设、备份、故事包、健康状态）可零运行时依赖构造", () => {
		const health: HealthView = {
			status: "ok",
			version: { major: 0, minor: 1, patch: 0 },
			schemaVersion: 95,
		};
		const stagePanel: StoryStagePanelsResponse = {
			enabled: true,
			nodeId: "n-1",
			panels: [
				{
					panelId: "native.default",
					title: "当前局面",
					placement: "dock",
					sections: [],
				},
			],
		};
		const persona: PersonaDto = {
			id: "p-1",
			name: "药师",
			description: "随身携带药箱的旅人",
			defaultRoleSlot: null,
			avatarMediaId: "media-1",
			injectPosition: "after",
			injectDepth: 2,
			injectRole: "system",
			defaultCardId: "card-1",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};
		const backupStatus: BackupStatusView = {
			fileBacked: true,
			schemaVersion: 95,
			dbSizeBytes: 4096,
			mediaFileCount: 1,
			mediaSizeBytes: 512,
			activeTurnCount: 0,
			activeAssistantCount: 0,
			lastBackupAt: null,
		};
		const packResult: ImportStoryPackResult = {
			story: {
				id: "s-1",
				title: "故事",
				createdAt: "2026-01-01T00:00:00.000Z",
				headNodeId: null,
			},
			counts: {
				nodes: 1,
				entities: 1,
				axioms: 0,
				rules: 0,
				playerEdits: 0,
				mediaFiles: 0,
			},
		};
		expect(health.schemaVersion).toBe(95);
		expect(stagePanel.panels[0]?.panelId).toBe("native.default");
		expect(persona.name).toBe("药师");
		expect(backupStatus.fileBacked).toBe(true);
		expect(packResult.counts.nodes).toBe(1);
	});
});
