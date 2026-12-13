import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseBlocks } from "@dramaticer/core/blocks";
import { describe, expect, it } from "vitest";
import {
	API_ERROR_CODES,
	type BackupStatusView,
	type ChannelUpdateInput,
	type ChannelView,
	type CharacterProfileExportDto,
	type CharacterProfileImportRequest,
	type CharacterProfileListRequest,
	type CharacterProfileListResponse,
	type CharacterProfileStoriesResponse,
	type CorrectionOpDto,
	type DefaultGenerationParamsView,
	type DeleteMediaBlobResponse,
	type EditCasGuard,
	type EncryptedSyncEnvelopeDto,
	type EntityAggregateDto,
	type HealthView,
	type ImportStoryPackResult,
	type JobsUpdatedPayload,
	type LanAccessStatus,
	type LanDeviceSession,
	type LanPairingTokenView,
	type LanRevokeSessionResult,
	type LanSessionsView,
	type LedgerSettledEvent,
	type LoreLibraryEntryDto,
	type LoreLibraryExportDto,
	type LoreLibrarySimulationRequest,
	type LoreLibrarySimulationResponse,
	type McpCallToolResponse,
	type McpPermissionManifestDto,
	type McpServerRecordDto,
	type MediaBlobDto,
	type MediaBlobListRequest,
	type MediaBlobListResponse,
	type MediaBlobUploadRequest,
	type NodeRewriteRange,
	type PersonaDto,
	type PromptEntryDto,
	type PromptReorderRequest,
	type RerankerProbeResult,
	type RerankerUpdateInput,
	type RerankerView,
	SSE_EVENT_NAMES,
	type SandboxStorageMutationRequest,
	type SandboxStorageSnapshotView,
	type ServerConnectedEvent,
	type ServerEventPayload,
	type StoryCastMemberDto,
	type StoryHealthSnapshotDto,
	type StoryLoreLibraryLinksView,
	type StoryProfileUpdateRequest,
	type StoryRevisionSnapshot,
	type StoryStagePanelsResponse,
	type StoryTextTransformLinksView,
	type StoryUpdatedPayload,
	type SyncApplyDeltaResponse,
	type SyncOplogListResponse,
	type TextAnchorSpan,
	type TextTransformExportDto,
	type TextTransformReorderRequest,
	type TextTransformTestRequest,
	type TextTransformTestResponse,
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

describe("Wave 1D 领域中性资产与预设协议", () => {
	it("完整构造角色档案、设定库、文本变换、演职员绑定与预设视图", () => {
		const profile = {
			id: "profile-1",
			name: "旅人",
			avatarMediaId: null,
			sourceBlobId: null,
			format: "dramaticer" as const,
			payloadJson: "{}",
			ext: {},
			tags: ["奇幻"],
			folder: "主角",
			favorite: true,
			creatorNotes: "测试档案",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		};
		const profileListRequest: CharacterProfileListRequest = {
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
		const profileList: CharacterProfileListResponse = {
			profiles: [profile],
			total: 1,
		};
		const profileStories: CharacterProfileStoriesResponse = {
			profileId: profile.id,
			stories: [{ storyId: "story-1", title: "旅途", updatedAt: null }],
		};
		const profileExport: CharacterProfileExportDto = {
			version: 1,
			exportedAt: profile.createdAt,
			profiles: [profile],
		};
		const profileImport: CharacterProfileImportRequest = {
			profiles: [profile],
		};
		const castMember: StoryCastMemberDto = {
			storyId: "story-1",
			profileId: profile.id,
			entityId: "entity-1",
			talkativeness: 0.7,
			muted: false,
			sortOrder: 0,
			triggerKeywords: ["旅人"],
			updatedAt: profile.updatedAt,
		};
		const entry: LoreLibraryEntryDto = {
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
		const library = {
			id: "lore-1",
			name: "地理",
			description: "地点",
			entries: [entry],
			ext: {},
			createdAt: profile.createdAt,
			updatedAt: profile.updatedAt,
		};
		const libraryExport: LoreLibraryExportDto = {
			version: 1,
			exportedAt: profile.createdAt,
			libraries: [library],
		};
		const simulationRequest: LoreLibrarySimulationRequest = {
			storyId: "story-1",
			text: "抵达港口",
			enabled: true,
		};
		const simulation: LoreLibrarySimulationResponse = {
			text: simulationRequest.text,
			entries: [
				{
					libraryId: library.id,
					libraryName: library.name,
					entryId: entry.id,
					entryName: entry.name,
					applicable: true,
					matched: true,
					skipReason: null,
					content: entry.content,
				},
			],
		};
		const transform = {
			id: "transform-1",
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
			ext: {},
			updatedAt: profile.updatedAt,
		};
		const transformExport: TextTransformExportDto = {
			version: 1,
			exportedAt: profile.createdAt,
			transforms: [transform],
		};
		const reorder: TextTransformReorderRequest = {
			transformIds: [transform.id],
		};
		const transformTest: TextTransformTestRequest = {
			text: "待清理",
			scope: "display",
			transformIds: [transform.id],
		};
		const transformResult: TextTransformTestResponse = {
			storyId: "story-1",
			scope: "display",
			regexEnabled: true,
			inputText: transformTest.text,
			finalText: "已清理",
			totalRules: 1,
			executedRules: 1,
			matchedRules: 1,
			errorRules: 0,
			totalDurationMs: 1,
			steps: [],
		};
		const storyProfile: StoryProfileUpdateRequest = { profileId: profile.id };
		const libraryLinks: StoryLoreLibraryLinksView = {
			storyId: "story-1",
			links: [
				{
					storyId: "story-1",
					libraryId: library.id,
					enabled: true,
					priority: 10,
					updatedAt: profile.updatedAt,
				},
			],
		};
		const transformLinks: StoryTextTransformLinksView = {
			storyId: "story-1",
			links: [
				{
					storyId: "story-1",
					transformId: transform.id,
					enabled: true,
					sortOrder: 0,
					updatedAt: profile.updatedAt,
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
			cacheRetention: "none",
		};
		expect(profileListRequest.limit).toBe(20);
		expect(profileList.profiles[0]).toBe(profile);
		expect(profileStories.stories[0]?.storyId).toBe(libraryLinks.storyId);
		expect(profileExport.profiles[0]?.format).toBe("dramaticer");
		expect(profileImport.profiles[0]?.payloadJson).toBe("{}");
		expect(castMember.entityId).toBe("entity-1");
		expect(libraryExport.libraries[0]?.id).toBe(library.id);
		expect(simulation.entries[0]?.matched).toBe(true);
		expect(transformExport.transforms[0]?.sortOrder).toBe(
			reorder.transformIds.length - 1,
		);
		expect(transformResult.steps).toEqual([]);
		expect(transformTest.transformIds).toEqual([transform.id]);
		expect(storyProfile.profileId).toBe(profile.id);
		expect(transformLinks.links[0]?.transformId).toBe(transform.id);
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
			cacheRetention: "none",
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

	it("故事、任务与台账结算事件支持 bootId/versions、ledger.settled 与 D15 增量 DTO", () => {
		const connected: ServerConnectedEvent = {
			kind: "connected",
			bootId: "boot-1",
			versions: { "story.updated": 2, "ledger.settled": 1 },
			storyId: "story-1",
			at: "2026-12-11T00:00:00.000Z",
		};
		const ledgerSettled: LedgerSettledEvent = {
			kind: "ledger.settled",
			storyId: "story-1",
			nodeId: "node-2",
			memoryRevision: 5,
			at: connected.at,
		};
		const storyUpdated: StoryUpdatedPayload = {
			kind: "story.updated",
			storyId: "story-1",
			at: connected.at,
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
		const genericPayloads: ServerEventPayload[] = [
			connected,
			ledgerSettled,
			storyUpdated,
			jobsUpdated,
		];
		expect(JSON.parse(JSON.stringify(genericPayloads))).toEqual(
			genericPayloads,
		);
		expect(connected.bootId).toBe("boot-1");
		expect(ledgerSettled).not.toHaveProperty("quote");
		expect(storyUpdated.headRevision).toBe(12);
		expect(storyUpdated.editRevision).toBe(3);
		expect(jobsUpdated.healthCounts?.done).toBe(8);

		const anchor: TextAnchorSpan = { start: 4, end: 12 };
		const emptyAnchor: TextAnchorSpan = null;
		const range: NodeRewriteRange = { start: 0, end: 24, mode: "replace" };
		const correctionOp: CorrectionOpDto = {
			range,
			instruction: "更克制",
			persistWill: false,
			expectedRevision: 12,
		};
		const cas: EditCasGuard = { expectedEditRevision: 3 };
		const revisions: StoryRevisionSnapshot = {
			headRevision: 12,
			editRevision: 3,
			memoryRevision: 5,
		};
		const healthSnapshot: StoryHealthSnapshotDto = {
			storyId: "story-1",
			light: "yellow",
			paused: false,
			healthCounts: { pending: 0, running: 0, failed: 1, done: 4 },
			alerts: [
				{
					id: "alert-1",
					kind: "lock_rejected",
					severity: "warning",
					summary: "结算写入命中玩家锁",
					nodeId: "node-2",
					createdAt: connected.at,
				},
			],
			background: {
				light: "yellow",
				paused: false,
				failures: 1,
				failedNodeId: "node-2",
				failedFloorNo: 2,
				kind: "settle",
				model: null,
				channel: null,
				error: "timeout",
				at: connected.at,
				pendingCount: 0,
				runningCount: 0,
				staleBranches: [],
				activeReplay: null,
				roles: ["settler"],
			},
			updatedAt: connected.at,
		};
		const entityAggregate: EntityAggregateDto = {
			storyId: "story-1",
			entityId: "entity-1",
			profile: {
				entityId: "entity-1",
				storyId: "story-1",
				name: "林岚",
				kind: "character",
				aliases: ["队长"],
				roleInStory: "supporting",
				summary: "沉稳",
				publicProfile: "公开",
				deepProfile: "深层",
				secrets: [],
				habits: [],
				isFallback: false,
				updatedAt: connected.at,
			},
			relations: [],
			secrets: [],
			ledgerEntries: [],
		};
		expect(anchor?.end).toBe(12);
		expect(emptyAnchor).toBeNull();
		expect(correctionOp.range.mode).toBe("replace");
		expect(cas.expectedEditRevision).toBe(revisions.editRevision);
		expect(healthSnapshot.alerts[0]?.kind).toBe("lock_rejected");
		expect(entityAggregate.profile.name).toBe("林岚");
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

	it("局域网设备会话与 Android 深链协议字段类型完整且不含 tokenHash", () => {
		const session: LanDeviceSession = {
			id: "sess_abc123",
			deviceName: "iPhone · Safari",
			userAgent: "Mozilla/5.0 (iPhone)",
			ip: "192.168.1.20",
			createdAt: "2026-01-01T00:00:00.000Z",
			lastSeenAt: "2026-01-01T00:05:00.000Z",
			expiresAt: "2026-01-31T00:00:00.000Z",
		};
		const status: LanAccessStatus = {
			enabled: true,
			mode: "dynamic",
			canManage: true,
			port: 8787,
			urls: ["http://example.invalid:8787"],
			activeTokenExpiresAt: null,
			activeSessions: 1,
			passwordEnabled: false,
			sessions: [session],
		};
		const list: LanSessionsView = { sessions: [session] };
		const revoked: LanRevokeSessionResult = { revoked: true };
		const tokenView: LanPairingTokenView = {
			token: "AAAA-BBBB-CCCC-DDDD",
			expiresAt: "2026-01-01T00:05:00.000Z",
			ttlSeconds: 300,
			pairUrl: "http://example.invalid:8787/login?pair=AAAA-BBBB-CCCC-DDDD",
			pairUrls: ["http://example.invalid:8787/login?pair=AAAA-BBBB-CCCC-DDDD"],
			androidDeepLink:
				"dramaticer://pair?url=http%3A%2F%2Fexample.invalid%3A8787&pair=AAAA-BBBB-CCCC-DDDD",
		};
		expect(status.sessions).toHaveLength(1);
		expect(list.sessions[0]?.deviceName).toBe("iPhone · Safari");
		expect(revoked.revoked).toBe(true);
		expect(tokenView.androidDeepLink).toContain("dramaticer://pair?");
	});

	it("Wave 4+ MCP 与端到端加密同步 DTO 可零运行时依赖构造", () => {
		const server: McpServerRecordDto = {
			id: "mcp-1",
			name: "本地知识库",
			transport: {
				transport: "streamable-http",
				url: "https://example.invalid/rpc",
			},
			enabled: true,
			timeoutMs: 5000,
			approvedTools: ["search_lore"],
			discoveredTools: [
				{
					name: "search_lore",
					description: "检索外部设定",
					inputSchema: { type: "object" },
				},
			],
			lastDiscoveredAt: "2026-12-11T00:00:00.000Z",
			createdAt: "2026-12-11T00:00:00.000Z",
			updatedAt: "2026-12-11T00:00:00.000Z",
		};
		const manifest: McpPermissionManifestDto = {
			serverId: server.id,
			serverName: server.name,
			toolName: "write_note",
			description: "写入笔记",
			approvedTools: server.approvedTools,
			requiredPermission: "mcp.tool.call:mcp-1:write_note",
		};
		const callResp: McpCallToolResponse = {
			serverId: server.id,
			toolName: "search_lore",
			isError: false,
			content: [{ type: "text", text: "ok" }],
			trace: {
				serverId: server.id,
				toolName: "search_lore",
				transport: "streamable-http",
				durationMs: 12,
				timeoutMs: 5000,
				timedOut: false,
				ok: true,
			},
		};
		const oplog: SyncOplogListResponse = {
			deviceId: "dev-a",
			latestSeq: 1,
			latestHlc: "000001733952000000-0001-dev-a",
			entries: [
				{
					seq: 1,
					hlc: "000001733952000000-0001-dev-a",
					deviceId: "dev-a",
					entityTable: "nodes",
					entityId: "node-1",
					op: "upsert",
					payloadHash: "a".repeat(64),
					payloadJson: "{}",
					createdAt: "2026-12-11T00:00:00.000Z",
				},
			],
		};
		const envelope: EncryptedSyncEnvelopeDto = {
			version: 1,
			kdf: "scrypt",
			kdfParams: { N: 16384, r: 8, p: 1, keyLen: 32 },
			cipher: "aes-256-gcm",
			saltBase64: "AAAA",
			ivBase64: "BBBB",
			authTagBase64: "CCCC",
			ciphertextBase64: "DDDD",
			exportedAt: "2026-12-11T00:00:00.000Z",
			sourceDeviceId: "dev-a",
			fromSeq: 1,
			toSeq: 1,
			latestHlc: oplog.latestHlc,
		};
		const applyResp: SyncApplyDeltaResponse = {
			ok: true,
			summary: {
				applied: 1,
				skipped: 0,
				rejected: 0,
				branchCount: 2,
				storiesMerged: 1,
				nodesInserted: 1,
				playerEditsInserted: 0,
				assetsMerged: 0,
				mediaBlobsMerged: 0,
				divergingStoryIds: ["story-1"],
				mergedHlc: oplog.latestHlc,
			},
		};
		expect(manifest.requiredPermission).toContain("write_note");
		expect(callResp.trace.timedOut).toBe(false);
		expect(envelope.cipher).toBe("aes-256-gcm");
		expect(applyResp.summary.branchCount).toBe(2);
	});
});
