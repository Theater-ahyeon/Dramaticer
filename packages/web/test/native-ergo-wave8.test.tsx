import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	type ChatBackfillClient,
	estimateJsonlChatBackfill,
	runChatMemoryBackfill,
} from "../src/v4/ImportInto";
import {
	SHARED_IMPORT_EVENT,
	type SharedImportOutcome,
	type SharedImportWindow,
	consumePendingSharedImport,
	decodeBase64ToBytes,
	detectSharedImportMode,
	parseSharedImportPayload,
	sanitizeSharedFileName,
	sharedImportToastText,
	subscribeSharedImport,
} from "../src/v4/shared-import-bridge";

const readRepoFile = (relFromTest: string): string =>
	readFileSync(new URL(relFromTest, import.meta.url), "utf8");

describe("Wave 8C：Android 系统分享前端薄桥与 App 挂载", () => {
	it("文件名清洗拦截路径穿越与非法字符，并按 MIME 补齐扩展名", () => {
		expect(
			sanitizeSharedFileName("../../etc/evil.json", "application/json"),
		).toBe("evil.json");
		expect(
			sanitizeSharedFileName("C:\\Users\\demo\\..\\hero.png", "image/png"),
		).toBe("hero.png");
		expect(sanitizeSharedFileName("...card.charx", "application/zip")).toBe(
			"card.charx",
		);
		expect(sanitizeSharedFileName("", "application/json")).toBe(
			"shared-import.json",
		);
		expect(sanitizeSharedFileName("archive", "application/x-ndjson")).toBe(
			"archive.jsonl",
		);
		expect(
			sanitizeSharedFileName("_backup.dramaticer.zip", "application/zip"),
		).toBe("_backup.dramaticer.zip");
	});

	it("格式识别支持角色卡、故事包与聊天记录，并拒绝不支持格式", () => {
		expect(detectSharedImportMode("hero.png")).toBe("card");
		expect(detectSharedImportMode("hero.json")).toBe("card");
		expect(detectSharedImportMode("hero.CHARX")).toBe("card");
		expect(detectSharedImportMode("save.dramaticer.zip")).toBe("pack");
		expect(detectSharedImportMode("old.jsonl")).toBe("chat");
		expect(detectSharedImportMode("unnamed", "image/png")).toBe("card");
		expect(detectSharedImportMode("unnamed", "application/zip")).toBe("pack");
		expect(detectSharedImportMode("unnamed", "application/jsonl")).toBe("chat");
		expect(detectSharedImportMode("movie.mp4", "video/mp4")).toBeNull();
		expect(detectSharedImportMode("notes.txt", "text/plain")).toBeNull();
	});

	it("消费原生分享负载：正常解析 base64 文件，任何异常绝不静默返回中文错误", async () => {
		const sampleText = '{"name":"林雪"}';
		const b64 = Buffer.from(sampleText, "utf8").toString("base64");
		const ok = parseSharedImportPayload(
			JSON.stringify({
				name: "linxue.json",
				mime: "application/json",
				base64: b64,
			}),
		);
		expect(ok?.kind).toBe("ok");
		if (ok?.kind === "ok") {
			expect(ok.mode).toBe("card");
			expect(ok.file.name).toBe("linxue.json");
			expect(await ok.file.text()).toBe(sampleText);
			expect(sharedImportToastText(ok)).toContain("linxue.json");
		}

		// data URL 前缀兼容
		const bytes = decodeBase64ToBytes(`data:image/png;base64,${b64}`);
		expect(new TextDecoder().decode(bytes)).toBe(sampleText);

		// 无待消费内容返回 null
		expect(parseSharedImportPayload(null)).toBeNull();
		expect(parseSharedImportPayload("")).toBeNull();

		// 原生错误透传、损坏 JSON、坏 base64、不支持格式均给出明确中文错误
		expect(
			parseSharedImportPayload(
				JSON.stringify({ error: "分享文件超过 64 MiB 上限，无法导入" }),
			),
		).toEqual({
			kind: "error",
			message: "分享文件超过 64 MiB 上限，无法导入",
		});
		expect(parseSharedImportPayload("{ broken")?.kind).toBe("error");
		expect(
			parseSharedImportPayload({ name: "a.png", base64: "%%%not-base64%%%" })
				?.kind,
		).toBe("error");
		expect(
			parseSharedImportPayload({
				name: "video.mp4",
				mime: "video/mp4",
				base64: b64,
			})?.kind,
		).toBe("error");
	});

	it("subscribeSharedImport 初始化即检查冷启动待消费文件，并响应热启动事件与桥异常", () => {
		const listeners = new Map<string, Set<EventListener>>();
		let pending: string | null = JSON.stringify({
			name: "cold.charx",
			mime: "application/zip",
			base64: Buffer.from("PK\x03\x04", "binary").toString("base64"),
		});
		const fakeWin: SharedImportWindow = {
			DramaticerShare: {
				consumePendingImport() {
					const current = pending;
					pending = null;
					return current;
				},
			},
			addEventListener(type, listener) {
				const set = listeners.get(type) ?? new Set();
				set.add(listener);
				listeners.set(type, set);
			},
			removeEventListener(type, listener) {
				listeners.get(type)?.delete(listener);
			},
		};

		const received: SharedImportOutcome[] = [];
		const unsubscribe = subscribeSharedImport(
			(outcome) => received.push(outcome),
			fakeWin,
		);
		expect(received).toHaveLength(1);
		expect(received[0]).toMatchObject({ kind: "ok", mode: "card" });
		// 单次消费后再次调用返回 null
		expect(consumePendingSharedImport(fakeWin)).toBeNull();

		// 热启动事件触发
		pending = JSON.stringify({
			name: "warm.jsonl",
			mime: "application/x-ndjson",
			base64: Buffer.from('{"character_name":"云裳"}\n', "utf8").toString(
				"base64",
			),
		});
		for (const listener of listeners.get(SHARED_IMPORT_EVENT) ?? []) {
			listener(new Event(SHARED_IMPORT_EVENT));
		}
		expect(received).toHaveLength(2);
		expect(received[1]).toMatchObject({ kind: "ok", mode: "chat" });

		unsubscribe();
		expect(listeners.get(SHARED_IMPORT_EVENT)?.size ?? 0).toBe(0);

		// 原生桥抛错不静默
		const brokenWin: SharedImportWindow = {
			DramaticerShare: {
				consumePendingImport() {
					throw new Error("bridge exploded");
				},
			},
			addEventListener() {},
			removeEventListener() {},
		};
		expect(consumePendingSharedImport(brokenWin)).toEqual({
			kind: "error",
			message: "读取系统分享文件失败，请重试",
		});
	});

	it("App.tsx 挂载 SharedImportBridgeHost 且 Android 清单零新增存储权限", () => {
		const appSrc = readRepoFile("../src/App.tsx");
		expect(appSrc).toContain("subscribeSharedImport");
		expect(appSrc).toContain("SharedImportBridgeHost");
		expect(appSrc).toContain("NewStoryDialog");

		const manifest = readRepoFile("../../../apps/android/AndroidManifest.xml");
		expect(manifest).toContain("android.intent.action.SEND");
		expect(manifest).toContain("android.intent.action.VIEW");
		expect(manifest).toContain("image/png");
		expect(manifest).toContain("application/json");
		expect(manifest).toContain("application/zip");
		expect(manifest).toContain(".charx");
		expect(manifest).toContain(".jsonl");
		expect(manifest).not.toContain("READ_EXTERNAL_STORAGE");
		expect(manifest).not.toContain("WRITE_EXTERNAL_STORAGE");
		expect(manifest).not.toContain("READ_MEDIA_");
		expect(manifest).not.toContain("MANAGE_EXTERNAL_STORAGE");
	});
});

describe("Wave 8C：老存档 .jsonl 预估与一键补建记忆与百科", () => {
	it("estimateJsonlChatBackfill 精准统计助手/玩家/OOC/系统楼层与预估调用数", () => {
		const jsonl = `\uFEFF${[
			JSON.stringify({ character_name: "云裳", user_name: "旅人" }),
			JSON.stringify({ is_user: false, mes: "第一段正文" }),
			JSON.stringify({ is_user: true, mes: "玩家回复" }),
			JSON.stringify({
				is_user: false,
				is_system: true,
				mes: "OOC 指令",
				extra: { dramaticer: { turnKind: "director_cue" } },
			}),
			JSON.stringify({ is_user: false, is_system: true, mes: "系统旁白" }),
			JSON.stringify({ is_user: false, mes: "第二段正文" }),
		].join("\n")}\n\n`;

		const merged = estimateJsonlChatBackfill(jsonl, 1);
		expect(merged).toEqual({
			totalFloors: 5,
			assistantFloors: 2,
			userFloors: 2,
			systemFloors: 1,
			callsPerAssistantFloor: 1,
			estimatedCalls: 2,
			characterName: "云裳",
			parseError: null,
		});

		const split = estimateJsonlChatBackfill(jsonl, 2);
		expect(split.estimatedCalls).toBe(4);

		expect(estimateJsonlChatBackfill("   ").parseError).toContain("为空");
		expect(
			estimateJsonlChatBackfill('{"character_name":"云裳"}\n{broken')
				.parseError,
		).toContain("第 2 行");
	});

	it("runChatMemoryBackfill 按序执行豁免重放与百科重算，失败时明确返回不继续重算", async () => {
		const calls: string[] = [];
		const okClient: ChatBackfillClient = {
			async replayBackground(storyId, request) {
				calls.push(`replay:${storyId}:${request.startNodeId}:${request.mode}`);
				return {
					runId: "run-1",
					status: "committed",
					mode: "llm",
					replayGeneration: 1,
					recomputedNodes: 6,
					staleBranchHeadIds: [],
				};
			},
			async recomputeWiki(storyId) {
				calls.push(`wiki:${storyId}`);
				return {
					ok: true,
					pages: [{ id: "e1", name: "云裳" } as never],
					page: null,
				};
			},
		};

		const ok = await runChatMemoryBackfill("s-1", "n-1", okClient);
		expect(calls).toEqual(["replay:s-1:n-1:llm", "wiki:s-1"]);
		expect(ok).toEqual({
			status: "committed",
			recomputedNodes: 6,
			wikiPageCount: 1,
		});

		const failCalls: string[] = [];
		const failClient: ChatBackfillClient = {
			async replayBackground() {
				failCalls.push("replay");
				return {
					runId: "run-2",
					status: "failed",
					mode: "llm",
					replayGeneration: 1,
					recomputedNodes: 0,
					staleBranchHeadIds: [],
					error: "模型调用超时",
				};
			},
			async recomputeWiki() {
				failCalls.push("wiki");
				return { ok: true, pages: [], page: null };
			},
		};
		const failed = await runChatMemoryBackfill("s-2", "n-1", failClient);
		expect(failCalls).toEqual(["replay"]);
		expect(failed).toEqual({
			status: "failed",
			recomputedNodes: 0,
			wikiPageCount: 0,
			error: "模型调用超时",
		});
	});

	it("ImportInto.tsx 呈现 .jsonl 导入成功区与「补建记忆与百科」按钮且不自动花钱", () => {
		const src = readRepoFile("../src/v4/ImportInto.tsx");
		expect(src).toContain("补建记忆与百科");
		expect(src).toContain("chat-backfill-btn");
		expect(src).toContain("一次性导入豁免");
		expect(src).toContain("不占用常规 2N 间隙预算");
		expect(src).toContain("查看记忆与百科");
		expect(src).toContain("打开检视器");
	});
});
