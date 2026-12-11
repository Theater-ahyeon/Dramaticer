import { existsSync, readFileSync } from "node:fs";
import type {
	ChannelsView,
	EvidenceView,
	KnowledgeView,
	MemoryStateItem,
	RelationHistoryView,
	StoryView,
	StructuralCompareView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { ChannelWizard, sanitizeReturnTo } from "../src/v4/ChannelWizard";
import {
	DemoTourBanner,
	PlayNeedsModelNotice,
	isDemoStory,
} from "../src/v4/DemoTourBanner";
import { EvidencePanel } from "../src/v4/EvidencePanel";
import { KnowledgePanel } from "../src/v4/KnowledgePanel";
import { LedgerBoundsPanel } from "../src/v4/LedgerBoundsPanel";
import { PlayHeader } from "../src/v4/PlayHeader";
import { RelationPanel } from "../src/v4/RelationPanel";
import {
	SHORTCUT_GROUPS,
	ShortcutsModal,
	isShortcutInputTarget,
} from "../src/v4/ShortcutsModal";
import { StructuralComparePanel } from "../src/v4/StructuralComparePanel";

const readRepo = (rel: string): string =>
	readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

describe("Wave B2：五面板就地编辑锁定 + 示例引导 + 渠道返回流 + 移动44px顶栏与单快捷键弹窗", () => {
	it("1. 全部 5 个零 LLM 诊断面板提供就地编辑/锁定控件，并消费 B1 的 projectActorKnowledge", () => {
		const knowledgeData: KnowledgeView = {
			storyId: "s-1",
			nodeId: "n3",
			cast: [
				{
					who: "周明灯",
					knownCount: 1,
					mistakenCount: 1,
					unrecordedCount: 1,
					lastFloorNo: 3,
				},
			],
			selected: {
				who: "周明灯",
				known: [
					{
						id: "sec-1",
						text: "后台灯箱暗格藏着铜钥匙",
						nodeId: "n2",
						floorNo: 2,
						knowers: ["周明灯"],
						unlockWhen: null,
						locked: false,
						edited: false,
						learnedNodeId: "n2",
						learnedFloorNo: 2,
					},
				],
				mistaken: [
					{
						id: "sec-2",
						text: "密道其实通向水井",
						nodeId: "n3",
						floorNo: 3,
						knowers: ["沈晚照"],
						unlockWhen: "打开水井盖",
						locked: true,
						edited: false,
						belief: "以为密道通向二楼戏台",
					},
				],
				unrecorded: [
					{
						id: "sec-3",
						text: "账簿第三页被撕去",
						nodeId: "n3",
						floorNo: 3,
						knowers: ["沈晚照"],
						unlockWhen: null,
						locked: false,
						edited: false,
					},
				],
			},
		};
		const knowledgeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<KnowledgePanel
					storyId="s-1"
					data={knowledgeData}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(knowledgeHtml).toContain("设为不知情");
		expect(knowledgeHtml).toContain("改误解");
		expect(knowledgeHtml).toContain("清除误解");
		expect(knowledgeHtml).toContain("设为知情");
		expect(knowledgeHtml).toContain("标记误解");
		expect(knowledgeHtml).toContain("解锁");
		expect(knowledgeHtml).toContain("锁定");

		const evidenceData: EvidenceView = {
			storyId: "s-1",
			nodeId: "n3",
			items: [
				{
					target: "characters/周明灯/emotion",
					path: ["characters", "周明灯", "emotion"],
					label: "周明灯 · 情绪",
					value: "警觉",
					floorNo: 3,
				},
			],
			selected: {
				path: ["characters", "周明灯", "emotion"],
				label: "周明灯 · 情绪",
				current: { value: "警觉", nodeId: "n3", floorNo: 3 },
				quote: {
					text: "他悄悄握紧了袖口的黄铜小钥匙。",
					nodeId: "n3",
					floorNo: 3,
				},
				history: [
					{
						nodeId: "n1",
						floorNo: 1,
						op: "set",
						value: "平静",
						reason: "开场静候",
						source: "settler",
					},
					{
						nodeId: "n3",
						floorNo: 3,
						op: "set",
						value: "警觉",
						reason: "发现暗格动静",
						source: "settler",
					},
				],
				related: [],
				edits: [],
			},
		};
		const evidenceHtml = renderToStaticMarkup(
			<MemoryRouter>
				<EvidencePanel
					storyId="s-1"
					data={evidenceData}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(evidenceHtml).toContain("就地修正");
		expect(evidenceHtml).toContain("锁定");
		expect(evidenceHtml).toContain("清除");
		expect(evidenceHtml).toContain("回到这版");

		const relationData: RelationHistoryView = {
			storyId: "s-1",
			nodeId: "n3",
			pairs: [{ from: "周明灯", to: "沈晚照", changeCount: 1, lastFloorNo: 3 }],
			selected: {
				from: "周明灯",
				to: "沈晚照",
				lastFloorNo: 3,
				current: {
					affectionInner: "亲近",
					affectionOuter: "平常",
					inertia: "各自留三分余地",
				},
				changes: [
					{
						nodeId: "n3",
						floorNo: 3,
						field: "affectionInner",
						from: "平常",
						to: "亲近",
						reason: "后台携手查明暗格",
						source: "settler",
					},
				],
			},
		};
		const relationHtml = renderToStaticMarkup(
			<MemoryRouter>
				<RelationPanel
					storyId="s-1"
					data={relationData}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(relationHtml).toContain("保存并锁定关系");
		expect(relationHtml).toContain("清除内在好感");
		expect(relationHtml).toContain("内在好感：亲近");
		expect(relationHtml).toContain("外在好感：平常");

		const stateItems: MemoryStateItem[] = [
			{
				target: "周明灯.体力",
				owner: "周明灯",
				path: ["周明灯", "体力"],
				item: "体力",
				value: 80,
				source: "player",
				nodeId: "n3",
				floorNo: 3,
				locked: true,
				history: [{ value: 90, source: "auto", floorNo: 2, nodeId: "n2" }],
			},
		];
		const boundsHtml = renderToStaticMarkup(
			<LedgerBoundsPanel
				storyId="s-1"
				initialBounds={{ "*.体力": { min: 0, max: 100, maxDeltaPerTurn: 10 } }}
				initialStateItems={stateItems}
			/>,
		);
		expect(boundsHtml).toContain("字段锁定与人工覆盖");
		expect(boundsHtml).toContain("周明灯 · 体力");
		expect(boundsHtml).toContain("点击就地修改该字段");
		expect(boundsHtml).toContain("解锁");
		expect(boundsHtml).toContain("恢复覆盖");

		const compareData: StructuralCompareView = {
			storyId: "s-1",
			ancestor: { nodeId: "n5", floorNo: 5 },
			a: { nodeId: "a1", floorNo: 6 },
			b: { nodeId: "a2", floorNo: 6 },
			state: [
				{
					path: ["characters", "周明灯", "trust"],
					label: "周明灯 · 信任",
					a: "怀疑",
					b: "坦诚",
				},
			],
			lines: [
				{
					id: "line-main",
					a: {
						id: "line-main",
						kind: "main",
						who: "周明灯",
						want: "追查后台暗格",
						obstacle: "灯油将尽",
						countdown: 2,
						preparations: [],
					},
					b: {
						id: "line-main",
						kind: "main",
						who: "周明灯",
						want: "直面台柱质问",
						obstacle: "戏班在场",
						countdown: 1,
						preparations: [],
					},
				},
			],
			secrets: [
				{
					id: "sec-1",
					text: "后台灯箱暗格藏着铜钥匙",
					a: ["周明灯"],
					b: ["周明灯", "沈晚照"],
				},
			],
		};
		const compareHtml = renderToStaticMarkup(
			<StructuralComparePanel
				storyId="s-1"
				aNodeId="a1"
				bNodeId="a2"
				initialData={compareData}
			/>,
		);
		expect(compareHtml).toContain("用左版并锁定");
		expect(compareHtml).toContain("用右版并锁定");
		expect(compareHtml).toContain("就地改值");
	});

	it("2. DemoTourBanner 与 PlayNeedsModelNotice 提供 60 秒 3 步零成本交互导览与返回引导", () => {
		const demoStory: Pick<StoryView, "id" | "title" | "tags"> = {
			id: "demo-1",
			title: "雾钟戏院 · 失窃的铜钥匙",
			tags: ["示例"],
		};
		const normalStory: Pick<StoryView, "id" | "title" | "tags"> = {
			id: "s-2",
			title: "普通故事",
			tags: [],
		};
		expect(isDemoStory(demoStory)).toBe(true);
		expect(isDemoStory(normalStory)).toBe(false);

		const tourHtml = renderToStaticMarkup(
			<MemoryRouter>
				<DemoTourBanner
					storyId="demo-1"
					onJumpFloor6={vi.fn()}
					onOpenTree={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(tourHtml).toContain("60 秒零成本上手");
		expect(tourHtml).toContain("周明灯");
		expect(tourHtml).toContain("接上模型，续写第 7 楼");
		expect(tourHtml).toContain("/settings?returnTo=%2Fstories%2Fdemo-1%2Fplay");

		const normalNoticeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<PlayNeedsModelNotice
					storyId="s-2"
					story={normalStory}
					onJumpFloor6={vi.fn()}
					onOpenTree={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(normalNoticeHtml).toContain(
			"/settings?returnTo=%2Fstories%2Fs-2%2Fplay",
		);
		expect(normalNoticeHtml).not.toContain("接上模型，续写第 7 楼");
	});

	it("3. ChannelWizard 去重模型输入并安全支持 returnTo 回跳", () => {
		expect(sanitizeReturnTo("/stories/demo-1/play")).toBe(
			"/stories/demo-1/play",
		);
		expect(
			sanitizeReturnTo(["https:", "//evil.example/phish"].join("")),
		).toBeNull();
		expect(sanitizeReturnTo("//evil.example")).toBeNull();
		expect(sanitizeReturnTo("/\\evil.com")).toBeNull();
		expect(sanitizeReturnTo("/stories/demo-1/play\nLocation: evil")).toBeNull();
		expect(sanitizeReturnTo("/settings?foo=1")).toBeNull();
		expect(sanitizeReturnTo("/Settings/channels")).toBeNull();
		expect(sanitizeReturnTo("/SETTINGS")).toBeNull();

		const view: ChannelsView = {
			channels: [
				{
					id: "ch-1",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:4100/v1",
					apiKeyEnv: "DRAMATICER_KEY_CH1",
					apiKeySet: true,
					requestsPerMinute: 0,
					maxRetries: 2,
					retryBaseDelayMs: 1000,
					timeoutMs: 120000,
					cacheRetention: "short",
				},
			],
			models: [
				{
					alias: "ch-1-gpt",
					id: "gpt-4o-mini",
					contextWindow: 131072,
					maxTokens: 8192,
					reasoning: false,
					enabled: true,
					channels: ["ch-1"],
					probe: null,
					fallback: null,
				},
			],
			embeddings: [],
			roles: {
				writer: "ch-1-gpt",
				settler: "ch-1-gpt",
				planner: "ch-1-gpt",
				judge: "ch-1-gpt",
			},
			configuredRoles: { writer: "ch-1-gpt" },
			warnings: [],
			reranker: null,
		};
		const html = renderToStaticMarkup(
			<MemoryRouter
				initialEntries={["/settings?returnTo=%2Fstories%2Fs1%2Fplay"]}
			>
				<ChannelWizard view={view} onSaved={vi.fn()} />
			</MemoryRouter>,
		);
		expect(html).toContain("wizard-model-field");
		expect(html).toContain("正文模型");
		expect(html).not.toContain("从已知模型列表挑选");
		expect(html).not.toContain("背景模型也可选已有模型");

		const wizardSrc = readRepo("packages/web/src/v4/ChannelWizard.tsx");
		expect(wizardSrc).toContain("回到故事继续 →");
	});

	it("4. 删除 ShortcutsDialog，统一 ShortcutsModal，分离收起右栏与沉浸阅读，并落实移动端 4 锚点与 44px 触控尺寸", () => {
		expect(
			existsSync(new URL("../src/v4/ShortcutsDialog.tsx", import.meta.url)),
		).toBe(false);

		expect(isShortcutInputTarget(null)).toBe(false);
		expect(
			isShortcutInputTarget({
				tagName: "TEXTAREA",
				isContentEditable: false,
			} as unknown as EventTarget),
		).toBe(true);

		const modalHtml = renderToStaticMarkup(
			<ShortcutsModal open onClose={vi.fn()} />,
		);
		for (const cmd of [
			"/ooc",
			"/note",
			"/push",
			"/scene",
			"/search",
			"/zen",
			"/type",
		]) {
			expect(modalHtml).toContain(cmd);
		}
		expect(SHORTCUT_GROUPS.some((g) => g.title.includes("快捷指令"))).toBe(
			true,
		);

		const headerHtml = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="雾钟戏院"
					branches={[{ id: "n6", label: "主线" }]}
					headNodeId="n6"
					treeNodeCount={6}
					floorCount={6}
					busy={false}
					dockOpen={false}
					desktopDockCollapsed={false}
					writerModelLabel="gpt-4o-mini"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onToggleDesktopDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(headerHtml).toContain('data-testid="head-back-shelf"');
		expect(headerHtml).toContain('href="/"');
		expect(headerHtml).toContain('data-testid="head-title-trigger"');
		expect(headerHtml).toContain('class="btn sm dockbtn"');
		expect(headerHtml).toContain('class="btn ghost sm headmenu-trigger"');
		expect(headerHtml).toContain("收起右栏");
		expect(headerHtml).not.toContain("沉浸纯阅读");

		const headerSrc = readRepo("packages/web/src/v4/PlayHeader.tsx");
		expect(headerSrc).toContain("沉浸阅读");
		expect(headerSrc).not.toContain("沉浸纯阅读");

		const playSrc = readRepo("packages/web/src/v4/Play.tsx");
		expect(playSrc.split(/\r?\n/).length).toBeLessThanOrEqual(600);
		expect(playSrc).toContain("dramaticer:toggle-zen");
		expect(playSrc).toContain("收起右栏");

		const v4Css = readRepo("packages/web/src/v4/v4.css");
		expect(v4Css).toContain("min-height: 44px;");
		expect(v4Css).toContain("min-width: 44px;");
		expect(v4Css).not.toMatch(
			/@media\s*\(max-width:\s*(720|760|820|900|960)px\)/,
		);
		expect(readRepo("packages/web/src/v4/panels.css")).not.toMatch(
			/@media\s*\(max-width:\s*(680|720|880)px\)/,
		);
	});

	it("5. ApiClient 正确调用记忆状态、知识、词条回退与导演线编辑接口", async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const api = new ApiClient({
			baseUrl: "http://127.0.0.1:9999",
			fetch: async (input, init) => {
				calls.push({
					url: String(input),
					method: init?.method,
					body: typeof init?.body === "string" ? init.body : undefined,
				});
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});

		await api.updateKnowledge("s1", {
			secretId: "sec-1",
			who: "周明灯",
			knows: false,
			belief: "误信钥匙已丢失",
			locked: true,
		});
		await api.updateMemoryState("s1", {
			path: ["周明灯", "情绪"],
			value: "镇定",
			locked: true,
		});
		await api.rollbackMemoryEdit("s1", {
			target: "周明灯.情绪",
			value: "平静",
		});
		await api.editMemoryEntry("s1", {
			kind: "state",
			target: "周明灯.情绪",
			disabled: true,
		});
		await api.editDirectorLine("s1", {
			id: "line-main",
			locked: true,
			line: {
				id: "line-main",
				kind: "main",
				who: "周明灯",
				want: "先核对后台灯箱",
				obstacle: "",
				countdown: 3,
				preparations: [],
			},
		});

		expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
			"/api/stories/s1/memory/knowledge",
			"/api/stories/s1/memory/state",
			"/api/stories/s1/memory/rollback",
			"/api/stories/s1/memory/edit",
			"/api/stories/s1/director/line",
		]);
		expect(calls.every((c) => c.method === "POST")).toBe(true);
		expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
			secretId: "sec-1",
			who: "周明灯",
			knows: false,
		});
	});
});
