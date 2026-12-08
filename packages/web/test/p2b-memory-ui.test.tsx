import type {
	EvidenceView,
	KnowledgeView,
	RelationHistoryView,
	StructuralCompareView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { EvidencePanel } from "../src/v4/EvidencePanel";
import { KnowledgePanel } from "../src/v4/KnowledgePanel";
import { MemorySubSwitch, TimelineSceneExtras } from "../src/v4/MemorySubViews";
import { RelationPanel } from "../src/v4/RelationPanel";
import { ShellNav } from "../src/v4/ShellNav";
import { StructuralComparePanel } from "../src/v4/StructuralComparePanel";
import { MAX_CONCURRENT_TOASTS } from "../src/v4/ui";

describe("Phase 2b：零 LLM 记忆派生面板、结构对照与跨端细节", () => {
	it("KnowledgePanel 渲染人物知情、误以为与尚未记录三栏并带楼层直跳链接", () => {
		const data: KnowledgeView = {
			storyId: "s-1",
			nodeId: "n3",
			cast: [
				{
					who: "林疏",
					knownCount: 1,
					mistakenCount: 1,
					unrecordedCount: 0,
					lastFloorNo: 3,
				},
			],
			selected: {
				who: "林疏",
				known: [
					{
						id: "s1",
						text: "真钥匙在袖口里",
						nodeId: "n3",
						floorNo: 3,
						knowers: ["林疏"],
						unlockWhen: null,
						locked: false,
						edited: false,
						learnedNodeId: "n3",
						learnedFloorNo: 3,
					},
				],
				mistaken: [
					{
						id: "s2",
						text: "密信已转移",
						nodeId: "n2",
						floorNo: 2,
						knowers: ["陈墨"],
						unlockWhen: "核对暗号",
						locked: true,
						edited: false,
						belief: "以为密信还在抽屉里",
					},
				],
				unrecorded: [],
			},
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<KnowledgePanel
					storyId="s-1"
					data={data}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("真钥匙在袖口里");
		expect(html).toContain("林疏 以为：以为密信还在抽屉里");
		expect(html).toContain("/stories/s-1/play?node=n3");
	});

	it("EvidencePanel 渲染逐字出处、变化历史与同场关联", () => {
		const data: EvidenceView = {
			storyId: "s-1",
			nodeId: "n4",
			items: [
				{
					target: "characters/林疏/location",
					path: ["characters", "林疏", "location"],
					label: "林疏 · 位置",
					value: "钟楼二层",
					floorNo: 4,
				},
			],
			selected: {
				path: ["characters", "林疏", "location"],
				label: "林疏 · 位置",
				current: { value: "钟楼二层", nodeId: "n4", floorNo: 4 },
				quote: {
					text: "她拾级而上，推开了二层木门。",
					nodeId: "n4",
					floorNo: 4,
				},
				history: [
					{
						nodeId: "n4",
						floorNo: 4,
						op: "set",
						value: "钟楼二层",
						reason: "上楼查探",
						source: "settler",
					},
				],
				related: [
					{ id: "ev1", text: "二层传出钟声", nodeId: "n4", floorNo: 4 },
				],
				edits: [],
			},
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<EvidencePanel
					storyId="s-1"
					data={data}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("她拾级而上，推开了二层木门。");
		expect(html).toContain("上楼查探");
		expect(html).toContain("二层传出钟声");
	});

	it("RelationPanel 渲染内外好感刻度与转折历史", () => {
		const data: RelationHistoryView = {
			storyId: "s-1",
			nodeId: "n5",
			pairs: [{ from: "林疏", to: "陈墨", changeCount: 1, lastFloorNo: 5 }],
			selected: {
				from: "林疏",
				to: "陈墨",
				lastFloorNo: 5,
				current: {
					affectionInner: "亲近",
					affectionOuter: "平常",
					inertia: "中",
				},
				changes: [
					{
						nodeId: "n5",
						floorNo: 5,
						field: "affectionInner",
						from: "平常",
						to: "亲近",
						reason: "雨夜相助",
						source: "settler",
					},
				],
			},
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<RelationPanel
					storyId="s-1"
					data={data}
					error={null}
					loading={false}
					onReload={vi.fn()}
					onSelect={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("当前：亲近");
		expect(html).toContain("转折说明：雨夜相助");
		expect(html).toContain('data-direction="升"');
	});

	it("StructuralComparePanel 渲染状态、剧情线与知情三类差异", () => {
		const initialData: StructuralCompareView = {
			storyId: "s-1",
			ancestor: { nodeId: "u1", floorNo: 2 },
			a: { nodeId: "a1", floorNo: 3 },
			b: { nodeId: "a2", floorNo: 3 },
			state: [
				{
					path: ["characters", "林疏", "location"],
					label: "林疏 · 位置",
					a: "二层",
					b: "门厅",
				},
			],
			lines: [
				{
					id: "line-key",
					a: {
						id: "line-key",
						kind: "main",
						who: "林疏",
						want: "守住真钥匙",
						obstacle: "陈墨试探",
						countdown: 2,
						preparations: [],
					},
					b: null,
				},
			],
			secrets: [
				{ id: "sec-1", text: "真钥匙下落", a: ["林疏"], b: ["林疏", "陈墨"] },
			],
		};
		const html = renderToStaticMarkup(
			<StructuralComparePanel
				storyId="s-1"
				aNodeId="a1"
				bNodeId="a2"
				initialData={initialData}
			/>,
		);
		expect(html).toContain("林疏 · 位置");
		expect(html).toContain(
			"林疏想要守住真钥匙（阻碍：陈墨试探） · 倒计时 2 拍",
		);
		expect(html).toContain("真钥匙下落");
	});

	it("TimelineSceneExtras、MemorySubSwitch 与移动端工具菜单渲染完整", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemorySubSwitch
					label="局面视图"
					value="evidence"
					options={[
						["table", "局面表格"],
						["evidence", "事证核对"],
					]}
					onChange={vi.fn()}
				/>
				<TimelineSceneExtras
					storyId="s-1"
					sceneId="n8"
					startNodeId="n5"
					boundary="scene-ends"
					cluesOpened={["暗门钥匙"]}
					cluesClosed={["旧纸条"]}
					informed={[{ who: "林疏", fact: "发现暗格", via: "told" }]}
				/>
				<ShellNav
					railCollapsed={false}
					onToggleRailCollapsed={vi.fn()}
					inStory={true}
					activeStoryId="s-1"
					base="/stories/s-1"
					storyTitle="钟楼"
					current="play"
					theme="auto"
					onCycleTheme={vi.fn()}
					toolsOpen={true}
					onToggleTools={vi.fn()}
					onCloseTools={vi.fn()}
					onOpenAssistant={vi.fn()}
					onOpenInspector={vi.fn()}
					onOpenShortcuts={vi.fn()}
					onOpenPalette={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("切场：自然切场");
		expect(html).toContain("从场首读");
		expect(html).toContain("从场尾读");
		expect(html).toContain("暗门钥匙");
		expect(html).toContain("旧纸条");
		expect(html).toContain("本场知情 · 1");
		expect(html).toContain("命令面板");
		expect(MAX_CONCURRENT_TOASTS).toBe(3);
	});
});
