import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AsyncUnitOfWorkError,
	CORE_BUS_EVENTS,
	CORE_BUS_SERVICES,
	CORE_EXTENSION_POINTS,
	CasConflictError,
	DEFAULT_NOVELAI_PARAMETERS,
	StoryStore,
	createCompiledTurnIR,
	findLockingPrefix,
	fingerprintColdPrefix,
	isAsyncUnitOfWorkError,
	isCasConflictError,
	isCompiledTurnIR,
	isPathAllowedByPrefixes,
	isPathPrefix,
	isRegisteredBusEvent,
	isRegisteredBusService,
	parseStateTargetPath,
	serializeCompiledTurnIR,
	stateTargetOfPath,
} from "../src/index.js";

const tempDirs: string[] = [];

function openTempStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-uow-"));
	tempDirs.push(dir);
	return StoryStore.open(join(dir, "story.sqlite"));
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

describe("L0 domain contracts", () => {
	it("CasConflictError 携带标准 409 与冲突详情", () => {
		const err = new CasConflictError({
			code: "CAS_CONFLICT",
			storyId: "s-1",
			expectedHeadId: "n-1",
			actualHeadId: "n-2",
			expectedRevision: 3,
			actualRevision: 4,
		});
		expect(err.statusCode).toBe(409);
		expect(err.code).toBe("CAS_CONFLICT");
		expect(isCasConflictError(err)).toBe(true);
		expect(isCasConflictError(new Error("other"))).toBe(false);
		expect(Object.isFrozen(err.details)).toBe(true);
	});

	it("台账路径前缀锁与写域前缀校验纯函数行为正确", () => {
		const outfitPath = ["character", "林雪", "outfit"];
		const injuriesPath = ["character", "林雪", "injuries"];
		const charPath = ["character", "林雪"];

		expect(parseStateTargetPath(stateTargetOfPath(outfitPath))).toEqual(
			outfitPath,
		);
		expect(parseStateTargetPath("not-json")).toBeNull();
		expect(isPathPrefix(charPath, outfitPath)).toBe(true);
		expect(isPathPrefix(outfitPath, injuriesPath)).toBe(false);

		// 锁父路径拦住全部子字段；锁单个叶字段不挡兄弟字段，但挡整对象覆写
		expect(findLockingPrefix(outfitPath, [charPath])).toEqual(charPath);
		expect(findLockingPrefix(injuriesPath, [outfitPath])).toBeNull();
		expect(findLockingPrefix(charPath, [outfitPath])).toEqual(outfitPath);

		// 领域中性前缀写域限制
		expect(isPathAllowedByPrefixes(["mvu", "hp"], ["mvu"])).toBe(true);
		expect(isPathAllowedByPrefixes(["mvu", "stats", "hp"], ["mvu.stats"])).toBe(
			true,
		);
		expect(isPathAllowedByPrefixes(outfitPath, ["mvu"])).toBe(false);
		expect(isPathAllowedByPrefixes(outfitPath, undefined)).toBe(true);
		expect(isPathAllowedByPrefixes(outfitPath, [])).toBe(false);
	});

	it("CompiledTurnIR 品牌冻结并确定性序列化多角色 hotSuffix 与 assistantPrefill", () => {
		const ir = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色设定" }],
			chapterArchives: [
				{
					id: "arc-1",
					startNodeId: "n1",
					endNodeId: "n10",
					content: "第一章摘要",
				},
			],
			historyBlocks: [
				{ nodeId: "n11", role: "user", content: "上一轮玩家" },
				{ nodeId: "n12", role: "assistant", content: "上一轮回复" },
			],
			hotSuffix: [
				{ role: "system", content: "动态设定与此刻局面" },
				{ role: "assistant", content: "多角色过渡提示" },
				{ role: "user", content: "本轮玩家输入" },
			],
			contract: { role: "system", content: "WRITING_CONTRACT" },
			assistantPrefill: "夜雨敲打着窗棂，",
		});

		expect(isCompiledTurnIR(ir)).toBe(true);
		expect(isCompiledTurnIR({ ...ir })).toBe(false);
		expect(Object.isFrozen(ir)).toBe(true);
		expect(Object.isFrozen(ir.coldPrefix)).toBe(true);
		expect(Object.isFrozen(ir.hotSuffix)).toBe(true);
		expect(ir.cache.coldPrefixHash).toBe(
			fingerprintColdPrefix(
				ir.coldPrefix,
				ir.chapterArchives,
				ir.historyBlocks,
			),
		);

		const messages = serializeCompiledTurnIR(ir, { supportsPrefill: true });
		expect(messages.map((m) => m.role)).toEqual([
			"system",
			"system",
			"user",
			"assistant",
			"system",
			"assistant",
			"system",
			"user",
			"assistant",
		]);
		expect(messages[6]?.content).toBe("WRITING_CONTRACT");
		expect(messages[7]?.content).toBe("本轮玩家输入");
		expect(messages[8]?.content).toBe("夜雨敲打着窗棂，");

		const withoutPrefill = serializeCompiledTurnIR(ir, {
			supportsPrefill: false,
		});
		expect(withoutPrefill.length).toBe(8);

		const nudged = serializeCompiledTurnIR(ir, {
			supportsPrefill: false,
			prefillFallback: "nudge",
		});
		expect(nudged[8]?.role).toBe("system");
		expect(nudged[8]?.content).toContain("夜雨敲打着窗棂，");
	});

	it("5 点核心扩展总线与强类型事件/服务命名空间注册表完备", () => {
		expect(CORE_EXTENSION_POINTS).toEqual([
			"content.codec",
			"context.contributor",
			"world.schemaAndGuard",
			"world.gapJob",
			"view.stageAndBlock",
		]);
		expect(isRegisteredBusEvent(CORE_BUS_EVENTS.FLOOR_ADDED)).toBe(true);
		expect(isRegisteredBusEvent("unregistered:event")).toBe(false);
		expect(isRegisteredBusService(CORE_BUS_SERVICES.TRANSPORT_REWRITER)).toBe(
			true,
		);
		expect(isRegisteredBusService("unregistered:service")).toBe(false);
	});
});

describe("UnitOfWork 同步单事务与防 async 护栏", () => {
	it("跨域写入（nodes + state_diffs + player_edits）成功原子提交，中途抛错 100% 回滚", () => {
		const store = openTempStore();
		store.createStory({ id: "s1", title: "测试故事" });

		expect(() =>
			store.uow.run(({ nodes, ledgerDiffs, playerEdits }) => {
				const n1 = nodes.appendNode({
					id: "n1",
					storyId: "s1",
					parentId: null,
					role: "assistant",
					raw: "开场正文",
				});
				ledgerDiffs.appendStateDiff({
					storyId: "s1",
					nodeId: n1.id,
					path: ["scene", "place"],
					op: "set",
					value: "旧书店",
					source: "settler",
				});
				playerEdits.savePlayerEdit({
					storyId: "s1",
					nodeId: n1.id,
					kind: "state",
					target: stateTargetOfPath(["scene", "place"]),
					value: "旧书店",
					locked: true,
				});
				throw new Error("模拟跨域写入中途失败");
			}),
		).toThrow("模拟跨域写入中途失败");

		// 数据库零部分写入残留
		expect(store.getNode("n1")).toBeNull();
		expect(store.getHead("s1")).toBeNull();
		expect(store.listPlayerEdits("s1")).toEqual([]);

		// 正常同步提交后全部可见
		const committed = store.uow.run(({ nodes, ledgerDiffs, playerEdits }) => {
			const n1 = nodes.appendNode({
				id: "n1",
				storyId: "s1",
				parentId: null,
				role: "assistant",
				raw: "开场正文",
			});
			ledgerDiffs.appendStateDiff({
				storyId: "s1",
				nodeId: n1.id,
				path: ["scene", "place"],
				op: "set",
				value: "旧书店",
				source: "settler",
			});
			playerEdits.savePlayerEdit({
				storyId: "s1",
				nodeId: n1.id,
				kind: "state",
				target: stateTargetOfPath(["scene", "place"]),
				value: "旧书店",
				locked: true,
			});
			return n1;
		});

		expect(committed.id).toBe("n1");
		expect(store.getHead("s1")?.id).toBe("n1");
		expect(store.getStateSnapshot("n1").state).toEqual({
			scene: { place: "旧书店" },
		});
		expect(store.listPlayerEdits("s1")).toHaveLength(1);
		store.close();
	});

	it("嵌套 UnitOfWork.run 通过 SAVEPOINT 隔离内部回滚", () => {
		const store = openTempStore();
		store.createStory({ id: "s1", title: "嵌套事务" });

		store.uow.run(({ nodes }) => {
			const n1 = nodes.appendNode({
				id: "n1",
				storyId: "s1",
				parentId: null,
				role: "user",
				raw: "第一楼",
			});
			expect(() =>
				store.uow.run((inner) => {
					inner.nodes.appendNode({
						id: "n2",
						storyId: "s1",
						parentId: n1.id,
						role: "assistant",
						raw: "失败楼层",
					});
					throw new Error("内层失败");
				}),
			).toThrow("内层失败");
		});

		expect(store.getNode("n1")).not.toBeNull();
		expect(store.getNode("n2")).toBeNull();
		expect(store.getHead("s1")?.id).toBe("n1");
		store.close();
	});

	it("传入 async 回调或返回任意 Thenable 时立即同步抛错并回滚释放写锁", () => {
		const store = openTempStore();
		store.createStory({ id: "s1", title: "防异步锁库" });

		let caughtAsync: unknown;
		try {
			store.uow.run(async ({ nodes }) => {
				nodes.appendNode({
					id: "n-async",
					storyId: "s1",
					parentId: null,
					role: "user",
					raw: "异步前同步写入",
				});
				await Promise.resolve();
				throw new Error("后续微任务错误也不得触发未处理拒绝");
			});
		} catch (error) {
			caughtAsync = error;
		}
		expect(caughtAsync).toBeInstanceOf(AsyncUnitOfWorkError);
		expect(isAsyncUnitOfWorkError(caughtAsync)).toBe(true);
		expect(store.getNode("n-async")).toBeNull();
		expect(store.getHead("s1")).toBeNull();

		// 任意自定义 Thenable 同样被同步拦截并回滚
		const thenKey = "then";
		const customThenable = Object.defineProperty({}, thenKey, {
			value(resolve: (value: number) => void) {
				resolve(42);
			},
		});
		expect(() =>
			store.uow.run(({ nodes }) => {
				nodes.appendNode({
					id: "n-thenable",
					storyId: "s1",
					parentId: null,
					role: "user",
					raw: "thenable 前写入",
				});
				return customThenable;
			}),
		).toThrow(AsyncUnitOfWorkError);
		expect(store.getNode("n-thenable")).toBeNull();

		// 写锁已干净释放，后续同步事务可立刻提交
		const ok = store.uow.run(({ nodes }) =>
			nodes.appendNode({
				id: "n-ok",
				storyId: "s1",
				parentId: null,
				role: "user",
				raw: "后续同步写入成功",
			}),
		);
		expect(ok.id).toBe("n-ok");
		store.close();
	});
});

describe("三核心表窄端口行为契约", () => {
	it("PlayerEditsPort 与 LedgerDiffsPort 支持分支隔离与前缀锁拦截", () => {
		const store = openTempStore();
		store.createStory({ id: "s1", title: "前缀锁故事" });
		const n1 = store.ports.nodes.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第一楼",
		});
		const n2 = store.ports.nodes.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "分支 A",
		});
		const n2b = store.ports.nodes.appendNode({
			id: "n2b",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "分支 B",
		});

		// 在分支 A 的 n1 上锁定 character.林雪.outfit，在 n2 上锁定 summary
		store.ports.playerEdits.savePlayerEdit({
			storyId: "s1",
			nodeId: n1.id,
			kind: "state",
			target: stateTargetOfPath(["character", "林雪", "outfit"]),
			value: "蓝袍",
			locked: true,
		});
		store.ports.playerEdits.savePlayerEdit({
			storyId: "s1",
			nodeId: n2.id,
			kind: "summary",
			target: n2.id,
			value: { text: "玩家手写摘要" },
			locked: true,
		});

		expect(
			store.ports.playerEdits.getLockedEditValue("s1", "summary", n2.id, n2.id),
		).toEqual({ text: "玩家手写摘要" });
		// 分支 B 上看不到分支 A 的锁
		expect(
			store.ports.playerEdits.getLockedEditValue(
				"s1",
				"summary",
				n2.id,
				n2b.id,
			),
		).toBeNull();

		// 后台写入被锁定的 outfit 被丢弃，未锁定的 injuries 正常落盘
		const stored = store.ports.ledgerDiffs.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: n2.id,
				path: ["character", "林雪", "outfit"],
				op: "set",
				value: "红衣",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: n2.id,
				path: ["character", "林雪", "injuries"],
				op: "set",
				value: ["左肩擦伤"],
				source: "settler",
			},
		]);
		expect(stored).toHaveLength(1);
		expect(stored[0]?.path).toEqual(["character", "林雪", "injuries"]);
		expect(store.listMemoryRejections("s1")).toHaveLength(1);
		store.close();
	});

	it("NodesPort 公开表面不含任何修改 raw 或删除节点的方法（I4）", () => {
		const store = openTempStore();
		const protoNames = Object.getOwnPropertyNames(
			Object.getPrototypeOf(store.ports.nodes),
		);
		for (const name of protoNames) {
			expect(name.toLowerCase()).not.toContain("update");
			expect(name.toLowerCase()).not.toContain("delete");
			expect(name.toLowerCase()).not.toContain("raw");
		}
		store.close();
	});

	it("G5 扩展子端口跨域写入支持全量原子提交与回滚（stories/entities/ledger/scenes/directorLines/memory/turns/images/preferences）", () => {
		const store = openTempStore();
		try {
			store.createStory({ id: "s1", title: "初始标题" });
			const root = store.appendNode({
				id: "n-root",
				storyId: "s1",
				parentId: null,
				role: "user",
				raw: "开场请求",
			});
			const assistant = store.appendNode({
				id: "n-assistant",
				storyId: "s1",
				parentId: root.id,
				role: "assistant",
				raw: "首轮回复",
			});
			const workflow = store.saveImageWorkflow({
				kind: "novelai",
				name: "测试工作流",
				provider: "novelai",
				payload: DEFAULT_NOVELAI_PARAMETERS,
			});
			const card = store.insertLedgerChangeCard({
				id: "card-1",
				storyId: "s1",
				source: "player",
				sourceNodeId: assistant.id,
				text: "修改台账",
				diffs: [{ path: ["time", "current"], op: "set", value: "深夜" }],
				before: [{ path: ["time", "current"], existed: false }],
				status: "pending",
			});
			expect(card.status).toBe("pending");

			// 跨域写入中途抛错 -> 所有子端口改动全部回滚
			expect(() =>
				store.uow.run((ports) => {
					ports.stories.updateStoryTitle("s1", "应回滚的标题");
					ports.stories.setStoryValue("s1", "test.uow.flag", true);
					ports.entities.upsertEntity({
						id: "ent-1",
						storyId: "s1",
						kind: "character",
						name: "林雪",
						description: "主角",
						source: "player",
					});
					ports.ledger.updateLedgerChangeCardStatus(
						"card-1",
						"approved",
						"2026-01-01T00:00:00.000Z",
					);
					ports.scenes.saveSceneControl({
						storyId: "s1",
						nodeId: assistant.id,
						kind: "end-scene",
						payload: { note: "应回滚" },
					});
					ports.directorLines.insertPlotNotes([
						{
							storyId: "s1",
							sourceNodeId: assistant.id,
							text: "应回滚的伏笔",
						},
					]);
					ports.memory.insertMemoryEvents([
						{
							id: "mem-1",
							storyId: "s1",
							sourceNodeId: assistant.id,
							ordinal: 1,
							participants: ["林雪"],
							knowers: ["林雪"],
							importance: 0.7,
							text: "应回滚的记忆事件",
							source: "reflection",
						},
					]);
					ports.images.insertNodeImage({
						storyId: "s1",
						nodeId: assistant.id,
						workflowId: workflow.id,
						request: {
							characters: ["林雪"],
							scene: "雨夜街角",
							shot: "medium",
						},
						seed: 42,
					});
					ports.preferences.recordPreference({
						storyId: "s1",
						nodeId: assistant.id,
						kind: "choice",
						payload: { choiceText: "应回滚的选择" },
					});
					throw new Error("跨域事务中途失败");
				}),
			).toThrow("跨域事务中途失败");

			expect(store.getStory("s1")?.title).toBe("初始标题");
			expect(store.getStoryValue("s1", "test.uow.flag")).toBeNull();
			expect(store.getEntity("ent-1")).toBeNull();
			expect(store.getLedgerChangeCard("card-1")?.status).toBe("pending");
			expect(store.getSceneControl(assistant.id, "end-scene")).toBeNull();
			expect(store.getOpenPlotNotes("s1")).toEqual([]);
			expect(store.getEventsForPath(assistant.id)).toEqual([]);
			expect(store.countNodeImages(assistant.id)).toBe(0);
			expect(store.listPreferenceEvents("s1")).toEqual([]);

			// 嵌套异步回调也必须立即抛出 AsyncUnitOfWorkError 并回滚
			expect(() =>
				store.uow.run((ports) => {
					ports.stories.setStoryValue("s1", "test.uow.outer", "ok");
					expect(() =>
						store.uow.run(async (inner) => {
							inner.stories.setStoryValue("s1", "test.uow.inner", "bad");
						}),
					).toThrow(AsyncUnitOfWorkError);
				}),
			).not.toThrow();
			expect(store.getStoryValue("s1", "test.uow.outer")).toBe("ok");
			expect(store.getStoryValue("s1", "test.uow.inner")).toBeNull();
			expect(isAsyncUnitOfWorkError(new AsyncUnitOfWorkError())).toBe(true);
		} finally {
			store.close();
		}
	});
});
