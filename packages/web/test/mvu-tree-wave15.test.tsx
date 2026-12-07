import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { MemoryStateTab } from "../src/v4/MemoryLedgerTabs";
import {
	MvuTreePanel,
	applyMvuSubtreeLock,
	commitMvuLeafValue,
	toggleMvuLeafLock,
} from "../src/v4/MvuTreePanel";
import type {
	MemoryView,
	StateItem,
	WriteMemoryFn,
} from "../src/v4/memory-types";
import {
	type MvuTreeBranch,
	type MvuTreeLeaf,
	buildMvuTree,
	detectMvuValueKind,
	expandNestedValue,
	filterMvuTree,
	formatMvuCompactValue,
	hasMvuStateItems,
	summarizeSubtreeLock,
	validateMvuEditValue,
} from "../src/v4/mvu-tree-model";

function makeMvuItem(
	path: readonly string[],
	value: unknown,
	opts: {
		floorNo?: number;
		locked?: boolean;
		source?: string;
		nodeId?: string;
		history?: StateItem["history"];
	} = {},
): StateItem & { readonly nodeId?: string } {
	const floorNo = opts.floorNo ?? 5;
	const source = opts.source ?? "settler";
	return {
		target: JSON.stringify(path),
		path,
		owner: path.slice(0, -1).join(" · "),
		item: path.at(-1) ?? "",
		value,
		floorNo,
		source,
		locked: opts.locked ?? false,
		history: opts.history ?? [{ value, floorNo, source }],
		...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
	};
}

function makeSampleMvuItems(): (StateItem & { readonly nodeId?: string })[] {
	return [
		makeMvuItem(["mvu", "角色", "林雪", "好感度"], 68, {
			floorNo: 10,
			nodeId: "n10",
			locked: false,
			history: [
				{ value: 50, floorNo: 4, source: "settler" },
				{ value: 68, floorNo: 10, source: "settler" },
			],
		}),
		makeMvuItem(["mvu", "角色", "林雪", "信任"], true, {
			floorNo: 8,
			nodeId: "n8",
			locked: true,
		}),
		makeMvuItem(["mvu", "角色", "林雪", "备注"], "北塔重逢后神色放松", {
			floorNo: 10,
			nodeId: "n10",
			locked: false,
			history: [
				{ value: "北塔重逢后神色放松", floorNo: 10, source: "settler" },
			],
		}),
		makeMvuItem(["mvu", "背包", "槽位10"], "旧信封", {
			floorNo: 3,
			nodeId: "n3",
			locked: true,
		}),
		makeMvuItem(["mvu", "背包", "槽位2"], "青铜钥匙", {
			floorNo: 3,
			nodeId: "n3",
			locked: true,
		}),
		makeMvuItem(
			["mvu", "背包", "装备详情"],
			{
				主手: { 名称: "寒铁短剑", 耐久: 85 },
				消耗品: ["止血草", "火折子"],
			},
			{ floorNo: 6, nodeId: "n6", locked: false },
		),
		makeMvuItem(["mvu", "system.flags.hardMode"], false, {
			floorNo: 1,
			nodeId: "n1",
			locked: false,
		}),
		makeMvuItem(["mvu", "悬赏目标"], null, {
			floorNo: 2,
			nodeId: "n2",
			locked: false,
		}),
	];
}

function makeMemoryView(
	state: readonly StateItem[],
	headNodeId?: string,
): MemoryView & { readonly headNodeId?: string } {
	return {
		...(headNodeId ? { headNodeId } : {}),
		notebook: [],
		pages: [],
		situation: null,
		state,
		secrets: [],
		timeline: [],
		prefs: [],
		rejections: [],
	};
}

function findBranch(
	nodes: readonly (MvuTreeBranch | MvuTreeLeaf)[],
	key: string,
): MvuTreeBranch {
	for (const n of nodes) {
		if (n.kind === "branch") {
			if (n.key === key) return n;
			try {
				return findBranch(n.children, key);
			} catch {
				// continue
			}
		}
	}
	throw new Error(`找不到分支：${key}`);
}

function findLeaf(
	nodes: readonly (MvuTreeBranch | MvuTreeLeaf)[],
	fullPath: string,
): MvuTreeLeaf {
	for (const n of nodes) {
		if (n.kind === "leaf" && n.fullPath === fullPath) return n;
		if (n.kind === "branch") {
			try {
				return findLeaf(n.children, fullPath);
			} catch {
				// continue
			}
		}
	}
	throw new Error(`找不到叶子：${fullPath}`);
}

describe("Wave 15A：MVU 纯函数树模型、过滤、类型化校验与子树锁", () => {
	it("构建确定性排序的多层变量树，支持点路径分组、数字自然序与数组/对象嵌套展开", () => {
		const items = makeSampleMvuItems();
		const treeA = buildMvuTree(items, { headNodeId: "n10" });
		const treeB = buildMvuTree([...items].reverse(), { headNodeId: "n10" });
		expect(treeA).toEqual(treeB);
		expect(treeA.leafCount).toBe(8);
		expect(treeA.lockedCount).toBe(3);
		expect(treeA.updatedCount).toBe(2);

		// 分支优先于顶层叶子（system/背包/角色 排在 悬赏目标 之前）
		expect(treeA.nodes.at(-1)?.kind).toBe("leaf");
		expect(treeA.nodes.at(-1)?.key).toBe("悬赏目标");

		// 点号拼接路径自动拆成多层分支，同时保留叶子原始 item.path
		const flagLeaf = findLeaf(treeA.nodes, "mvu.system.flags.hardMode");
		expect(flagLeaf.item.path).toEqual(["mvu", "system.flags.hardMode"]);
		expect(flagLeaf.valueKind).toBe("boolean");

		// 槽位2 排在 槽位10 之前（数值自然序）
		const bagBranch = findBranch(treeA.nodes, "背包");
		const bagKeys = bagBranch.children.map((c) => c.key);
		expect(bagKeys.indexOf("槽位2")).toBeLessThan(bagKeys.indexOf("槽位10"));

		// 对象/数组值支持任意多层展开与摘要展示
		const equipLeaf = findLeaf(treeA.nodes, "mvu.背包.装备详情");
		expect(detectMvuValueKind(equipLeaf.item.value)).toBe("object");
		expect(formatMvuCompactValue(equipLeaf.item.value)).toBe("{2 键}");
		const nested = expandNestedValue(equipLeaf.item.value);
		expect(nested.map((e) => e.key)).toEqual(["消耗品", "主手"]);
		expect(
			nested[0]?.children.map((e) => `${e.key}=${String(e.value)}`),
		).toEqual(["[0]=止血草", "[1]=火折子"]);
		expect(
			nested[1]?.children.map((e) => `${e.key}=${String(e.value)}`),
		).toEqual(["名称=寒铁短剑", "耐久=85"]);
	});

	it("按路径与值关键字实时过滤，命中叶子时自动保留并展开全部祖先路径", () => {
		const tree = buildMvuTree(makeSampleMvuItems(), { headNodeId: "n10" });

		// 命中嵌套对象内的值「寒铁短剑」
		const byVal = filterMvuTree(tree, "寒铁短剑");
		expect(byVal.matchedLeaves).toBe(1);
		expect(byVal.autoExpandedIds.has("branch:mvu.背包")).toBe(true);
		expect(byVal.nodes).toHaveLength(1);
		expect(byVal.nodes[0]?.key).toBe("背包");

		// 命中多层深路径关键字「hardMode」
		const byPath = filterMvuTree(tree, "hardmode");
		expect(byPath.matchedLeaves).toBe(1);
		expect(byPath.autoExpandedIds.has("branch:mvu.system")).toBe(true);
		expect(byPath.autoExpandedIds.has("branch:mvu.system.flags")).toBe(true);

		// 命中本楼变更前值「50」
		const byPrev = filterMvuTree(tree, "50");
		expect(byPrev.matchedLeaves).toBe(1);
		expect(byPrev.autoExpandedIds.has("branch:mvu.角色")).toBe(true);
		expect(byPrev.autoExpandedIds.has("branch:mvu.角色.林雪")).toBe(true);

		// 无命中
		const none = filterMvuTree(tree, "完全不存在的变量");
		expect(none.matchedLeaves).toBe(0);
		expect(none.nodes).toEqual([]);
	});

	it("严格执行类型化编辑校验：bool、有限数值、字符串与安全 JSON", () => {
		expect(validateMvuEditValue("boolean", true)).toEqual({
			ok: true,
			value: true,
		});
		expect(validateMvuEditValue("boolean", "否")).toEqual({
			ok: true,
			value: false,
		});
		expect(validateMvuEditValue("boolean", "maybe").ok).toBe(false);

		expect(validateMvuEditValue("number", " -42.5 ")).toEqual({
			ok: true,
			value: -42.5,
		});
		expect(validateMvuEditValue("number", 0)).toEqual({ ok: true, value: 0 });
		expect(validateMvuEditValue("number", Number.NaN).ok).toBe(false);
		expect(validateMvuEditValue("number", Number.POSITIVE_INFINITY).ok).toBe(
			false,
		);
		expect(validateMvuEditValue("number", "NaN").ok).toBe(false);
		expect(validateMvuEditValue("number", "Infinity").ok).toBe(false);
		expect(validateMvuEditValue("number", "-Infinity").ok).toBe(false);
		expect(validateMvuEditValue("number", "1e400").ok).toBe(false);
		expect(validateMvuEditValue("number", "12px").ok).toBe(false);
		expect(validateMvuEditValue("number", "").ok).toBe(false);

		expect(validateMvuEditValue("string", "")).toEqual({ ok: true, value: "" });
		expect(validateMvuEditValue("string", "新状态")).toEqual({
			ok: true,
			value: "新状态",
		});

		expect(validateMvuEditValue("array", '["剑", 2]')).toEqual({
			ok: true,
			value: ["剑", 2],
		});
		expect(validateMvuEditValue("array", '{"a":1}').ok).toBe(false);
		expect(validateMvuEditValue("object", '{"hp":99}')).toEqual({
			ok: true,
			value: { hp: 99 },
		});
		expect(validateMvuEditValue("object", "[1,2]").ok).toBe(false);
		expect(validateMvuEditValue("object", "{bad}").ok).toBe(false);
		expect(validateMvuEditValue("object", '{"__proto__":{"p":1}}').ok).toBe(
			false,
		);
		expect(validateMvuEditValue("null", "null")).toEqual({
			ok: true,
			value: null,
		});
	});

	it("支持显式 floorDiffs 与 headNodeId 识别本楼更新与前值", () => {
		const items = makeSampleMvuItems();
		const byHead = buildMvuTree(items, { headNodeId: "n10" });
		const favor = findLeaf(byHead.nodes, "mvu.角色.林雪.好感度");
		expect(favor.diff).toEqual({
			floorNo: 10,
			isNew: false,
			previousValue: 50,
		});
		const note = findLeaf(byHead.nodes, "mvu.角色.林雪.备注");
		expect(note.diff).toEqual({
			floorNo: 10,
			isNew: true,
			previousValue: undefined,
		});
		const trust = findLeaf(byHead.nodes, "mvu.角色.林雪.信任");
		expect(trust.diff).toBeNull();

		// 显式 floorDiffs 匹配
		const byExplicit = buildMvuTree(items, {
			floorDiffs: [
				{ path: ["mvu", "背包", "槽位2"], previousValue: "生锈铁钥" },
			],
		});
		expect(findLeaf(byExplicit.nodes, "mvu.背包.槽位2").diff).toEqual({
			floorNo: 3,
			isNew: false,
			previousValue: "生锈铁钥",
		});
		expect(findLeaf(byExplicit.nodes, "mvu.角色.林雪.好感度").diff).toBeNull();
	});

	it("编辑、单字段锁与子树一键锁/解锁严格走 /memory/state 网关", async () => {
		const tree = buildMvuTree(makeSampleMvuItems(), { headNodeId: "n10" });
		const onWrite = vi.fn<WriteMemoryFn>(async () => true);

		// 1. 非法数值拦截，绝不触发写入
		const favorLeaf = findLeaf(tree.nodes, "mvu.角色.林雪.好感度");
		const bad = await commitMvuLeafValue(favorLeaf, "Infinity", onWrite);
		expect(bad.ok).toBe(false);
		expect(onWrite).not.toHaveBeenCalled();

		// 2. 合法数值编辑走 /memory/state，附带回滚负载
		const good = await commitMvuLeafValue(favorLeaf, "88", onWrite);
		expect(good).toEqual({ ok: true, written: true });
		expect(onWrite).toHaveBeenCalledWith(
			favorLeaf.item.target,
			"/memory/state",
			{ path: ["mvu", "角色", "林雪", "好感度"], value: 88 },
			{
				path: "/memory/rollback",
				body: { target: favorLeaf.item.target, value: 68 },
			},
		);

		// 3. 单字段锁与解锁均走 /memory/state
		onWrite.mockClear();
		await toggleMvuLeafLock(favorLeaf, onWrite);
		expect(onWrite).toHaveBeenCalledWith(
			favorLeaf.item.target,
			"/memory/state",
			{ path: ["mvu", "角色", "林雪", "好感度"], value: 68, locked: true },
			{
				path: "/memory/state",
				body: { path: ["mvu", "角色", "林雪", "好感度"], locked: false },
			},
		);

		onWrite.mockClear();
		const trustLeaf = findLeaf(tree.nodes, "mvu.角色.林雪.信任");
		await toggleMvuLeafLock(trustLeaf, onWrite);
		expect(onWrite).toHaveBeenCalledWith(
			trustLeaf.item.target,
			"/memory/state",
			{ path: ["mvu", "角色", "林雪", "信任"], locked: false },
			{
				path: "/memory/state",
				body: {
					path: ["mvu", "角色", "林雪", "信任"],
					value: true,
					locked: true,
				},
			},
		);

		// 4. 子树混合状态 -> 一键仅锁定该子树下未锁的 2 个叶子
		onWrite.mockClear();
		const linBranch = findBranch(tree.nodes, "林雪");
		const summary = summarizeSubtreeLock(linBranch);
		expect(summary.nextAction).toBe("lock");
		expect(summary.unlockedLeaves).toHaveLength(2);
		expect(summary.lockedLeaves).toHaveLength(1);
		const lockedRes = await applyMvuSubtreeLock(linBranch, onWrite);
		expect(lockedRes).toEqual({ action: "lock", count: 2, failed: 0 });
		expect(onWrite).toHaveBeenCalledTimes(2);
		for (const call of onWrite.mock.calls) {
			expect(call[1]).toBe("/memory/state");
			expect(call[2].locked).toBe(true);
		}

		// 5. 全锁子树 -> 一键解锁该子树下全部叶子
		onWrite.mockClear();
		const allLockedTree = buildMvuTree(
			[
				makeMvuItem(["mvu", "阵营", "守夜盟", "声望"], 80, { locked: true }),
				makeMvuItem(["mvu", "阵营", "守夜盟", "警戒"], false, { locked: true }),
			],
			{ currentFloorNo: 5 },
		);
		const factionBranch = findBranch(allLockedTree.nodes, "守夜盟");
		expect(summarizeSubtreeLock(factionBranch).nextAction).toBe("unlock");
		const unlockedRes = await applyMvuSubtreeLock(factionBranch, onWrite);
		expect(unlockedRes).toEqual({ action: "unlock", count: 2, failed: 0 });
		expect(onWrite).toHaveBeenCalledTimes(2);
		for (const call of onWrite.mock.calls) {
			expect(call[1]).toBe("/memory/state");
			expect(call[2]).toEqual({
				path: expect.any(Array),
				locked: false,
			});
		}
	});
});

describe("Wave 15A：MvuTreePanel 渲染、无 MVU 零开销与样式守卫", () => {
	it("MvuTreePanel 渲染折叠树、类型化控件、本楼 diff 徽章、嵌套结构预览与子树锁按钮", () => {
		const items = makeSampleMvuItems();
		const tree = buildMvuTree(items, { headNodeId: "n10" });
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MvuTreePanel
					storyId="s1"
					items={items}
					headNodeId="n10"
					focus={null}
					fieldErrorKey={null}
					onWrite={vi.fn()}
					problem={() => null}
					initialExpandedIds={tree.branchIds}
					initialNestedIds={["mvu.背包.装备详情"]}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('data-testid="mvu-tree-panel"');
		expect(html).toContain("MVU 变量树");
		expect(html).toContain("全部展开");
		expect(html).toContain("全部收起");
		expect(html).toContain('aria-label="搜索 MVU 变量"');
		expect(html).toContain("锁定此子树");
		expect(html).toContain('role="switch"');
		expect(html).toContain('data-mvu-input="number"');
		expect(html).toContain('data-mvu-input="string"');
		expect(html).toContain('data-testid="mvu-floor-updated"');
		expect(html).toContain("本楼更新");
		expect(html).toContain("前值：50");
		expect(html).toContain("前值：无（本楼新增）");
		expect(html).toContain("寒铁短剑");
		expect(html).toContain("[0]");
		expect(html).toContain("止血草");
		expect(html).toContain('href="/stories/s1/play?floor=10"');
	});

	it("纯原生无 MVU 故事在 MemoryStateTab 中零渲染且通过 React.lazy 实现按需加载", () => {
		const nativeOnly = makeMemoryView([
			{
				target: '["character","林雪","location"]',
				path: ["character", "林雪", "location"],
				owner: "character · 林雪",
				item: "location",
				ownerLabel: "人物 · 林雪",
				itemLabel: "位置",
				value: "北塔",
				floorNo: 3,
				source: "settler",
				locked: false,
				history: [],
			},
		]);
		expect(hasMvuStateItems(nativeOnly.state)).toBe(false);

		const nativeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryStateTab
					storyId="s-native"
					data={nativeOnly}
					focus={null}
					fieldErrorKey={null}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(nativeHtml).not.toContain("mvu-tree-panel");
		expect(nativeHtml).not.toContain("正在加载 MVU 变量树");
		expect(nativeHtml).toContain("北塔");

		// 源码守卫：MemoryLedgerTabs 仅通过 React.lazy 懒加载 MvuTreePanel，禁止静态导入
		const tabsSrc = readFileSync(
			new URL("../src/v4/MemoryLedgerTabs.tsx", import.meta.url),
			"utf8",
		);
		expect(tabsSrc).toContain('lazy(() => import("./MvuTreePanel"))');
		expect(tabsSrc).not.toMatch(/from\s+["']\.\/MvuTreePanel["']/);
		expect(tabsSrc).not.toMatch(/from\s+["']\.\/mvu-tree-model["']/);

		// 含 MVU 条目时挂入懒加载边界，且不把扁平 mvu 行混进原生表
		const mixedHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryStateTab
					storyId="s-mvu"
					data={makeMemoryView(
						[...nativeOnly.state, ...makeSampleMvuItems()],
						"n10",
					)}
					focus={null}
					fieldErrorKey={null}
					onWrite={vi.fn()}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(mixedHtml).toContain("正在加载 MVU 变量树");
		expect(mixedHtml).toContain("北塔");
		expect(mixedHtml).not.toContain("system.flags.hardMode");
	});

	it("panels.css MVU 树样式零 backdrop-filter、零硬编码 hex 并限制移动端深层缩进防横向溢出", () => {
		const css = readFileSync(
			new URL("../src/v4/panels.css", import.meta.url),
			"utf8",
		);
		expect(css).not.toMatch(/backdrop-filter/);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).toContain(".mvu-node");
		expect(css).toContain("min(var(--mvu-d, 0), 4)");
		expect(css).toContain("overflow-wrap: anywhere;");
	});
});
