import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseBlocks } from "@dramaticer/core/blocks";
import { describe, expect, it } from "vitest";
import {
	API_ERROR_CODES,
	type BackupStatusView,
	type HealthView,
	type ImportStoryPackResult,
	type PersonaDto,
	type RerankerProbeResult,
	type RerankerUpdateInput,
	type RerankerView,
	SSE_EVENT_NAMES,
	type StoryStagePanelsResponse,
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
