import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	CharacterOutfit,
	StageModeStateView,
	StoryFloorsView,
	StoryPath,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
	MAX_CANON_STYLE_EXEMPLARS,
	expandCanonAliasesForBook,
	mergeStyleExemplars,
	pickRepresentativeCanonParagraphs,
	searchCanonChapterParagraphs,
} from "../src/v4/CanonBook";
import { FloorActionDialogs, FloorFixForm } from "../src/v4/FloorActionDialogs";
import {
	type FloorRowActions,
	MemoAssistantFloorRow,
	MemoUserFloorRow,
} from "../src/v4/FloorRow";
import * as PlayFloorListModule from "../src/v4/PlayFloorList";
import {
	SelectionRewritePopover,
	extractSelectionImageScene,
	pickSelectionImageCharacters,
} from "../src/v4/SelectionRewritePopover";
import {
	StageModeView,
	outfitsForStageCharacter,
	resolveStageOutfitSelection,
} from "../src/v4/StageModeView";

const noop = () => {};
const noopAsyncBool = async () => true;
const noopAsyncVoid = async () => {};

function sampleRowActions(): FloorRowActions {
	return {
		switchBranch: noopAsyncVoid,
		createSwipeCandidate: noopAsyncBool,
		editNodeCandidate: noopAsyncBool,
		retryNode: noop,
		copyFloorText: noopAsyncVoid,
		toggleMoreMenu: noop,
		closeMoreMenu: noop,
		touchNode: noop,
		branchHere: noop,
		openBookmarks: noop,
		setNotesOn: noop,
		setWhyOpen: noop,
		toggleFloorBookmark: noop,
		captureSelectionBeforeClick: noop,
		startFix: noop,
		organizeImages: noop,
		openContextFull: noop,
		inspectProseSelection: noop,
		sendChoice: noop,
		reloadPath: noop,
		toggleTtsParagraph: noop,
		revealHidden: noop,
		hideRevealed: noop,
		toggleRawView: noop,
		setText: noop,
		refresh: noop,
		onSandboxRejected: noop,
		toggleNotes: noop,
		setUndoFor: noop,
		undo: noop,
		reroll: noop,
		setFix: noop,
		setFixText: noop,
		submitFix: noop,
		openCheckpointDialog: noop,
		openForkDialog: noop,
	};
}

function sampleOutfits(): readonly CharacterOutfit[] {
	return [
		{
			id: "out-1",
			storyId: "s1",
			character: "林雪",
			name: "日常青衫",
			upperVisible: ["青衫"],
			upperHidden: [],
			fullVisible: ["青衫", "长裙"],
			fullHidden: [],
			isDefault: true,
			locked: false,
			createdAt: "2026-12-07T00:00:00.000Z",
			updatedAt: "2026-12-07T00:00:00.000Z",
		},
		{
			id: "out-2",
			storyId: "s1",
			character: "林雪",
			name: "雨夜蓑衣",
			upperVisible: ["斗笠", "蓑衣"],
			upperHidden: [],
			fullVisible: ["斗笠", "蓑衣", "长靴"],
			fullHidden: [],
			isDefault: false,
			locked: false,
			createdAt: "2026-12-07T00:00:00.000Z",
			updatedAt: "2026-12-07T00:00:00.000Z",
		},
		{
			id: "out-3",
			storyId: "s1",
			character: "陈伯",
			name: "粗布棉袄",
			upperVisible: ["粗布棉袄"],
			upperHidden: [],
			fullVisible: ["粗布棉袄"],
			fullHidden: [],
			isDefault: true,
			locked: false,
			createdAt: "2026-12-07T00:00:00.000Z",
			updatedAt: "2026-12-07T00:00:00.000Z",
		},
	];
}

function sampleStage(
	overrides: Partial<StageModeStateView> = {},
): StageModeStateView {
	return {
		enabled: true,
		storyId: "s1",
		nodeId: "n-2",
		sceneKey: "inn-rain",
		location: "青石渡口",
		weather: "细雨",
		atmosphere: "静谧",
		moodTag: "calm",
		sceneSummary: "雨夜客栈里的短暂休整。",
		sceneReviewNodeId: "n-2",
		activeBackground: null,
		availableBackgrounds: [],
		characters: [
			{
				name: "林雪",
				entityId: "ent-linxue",
				portraitUrl: null,
				outfit: "日常青衫",
				mood: "平静",
				posture: null,
				status: "在座",
				injuries: null,
				surfaceAttitude: null,
				lockedFields: [],
			},
			{
				name: "陈伯",
				entityId: "ent-chenbo",
				portraitUrl: null,
				outfit: "粗布棉袄",
				mood: "沉稳",
				posture: null,
				status: null,
				injuries: null,
				surfaceAttitude: null,
				lockedFields: [],
			},
		],
		pendingBackgroundJob: false,
		...overrides,
	};
}

describe("Wave 9C：原著别名检索与文风示范摘录", () => {
	it("别名扩展与整段检索返回完整不截断自然段及出处", () => {
		const entities = [
			{ name: "守门人", aliases: ["老门房", "陈伯"] },
			{ name: "旧渡口", aliases: ["古渡"] },
		];
		const expanded = expandCanonAliasesForBook("老门房", entities);
		expect(expanded.terms).toContain("守门人");
		expect(expanded.terms).toContain("老门房");
		expect(expanded.matchedEntities.map((item) => item.name)).toEqual([
			"守门人",
		]);

		const longParagraph = `守门人提灯巡夜，${"雨点打在青瓦上连成细密的声响。".repeat(30)}最后停在石碑前。`;
		const result = searchCanonChapterParagraphs({
			query: "老门房",
			chapters: [
				{
					id: "ch-1",
					ordinal: 1,
					title: "雨夜入门",
					paragraphs: [longParagraph, "少年站在檐下避雨。"],
				},
				{
					id: "ch-2",
					ordinal: 2,
					title: "渡口薄雾",
					paragraphs: ["古渡边雾气未散。"],
				},
			],
			entities,
		});
		expect(result.hits).toHaveLength(1);
		expect(result.hits[0]?.paragraph).toBe(longParagraph);
		expect(result.hits[0]?.citation).toBe("第 1 章《雨夜入门》第 1 段");
		expect(result.hits[0]?.matchedTerms).toContain("守门人");
	});

	it("自动挑选代表文段并支持写入故事 styleExemplars 的去重与上限控制", () => {
		const picked = pickRepresentativeCanonParagraphs(
			{
				ordinal: 1,
				title: "雨夜入门",
				paragraphs: [
					"短句。",
					"第一段较长的叙事描写，用来呈现雨夜山门外的湿冷空气、青石台阶上的积水倒影与人物克制的对话节奏，这一段特意写满六十余字，确保能够作为代表性文风示范段落。",
					"第二段则描写厅堂内烛火摇曳的光影层次、人物落座后的细微神态变化以及简洁克制的动作衔接，同样保持完整自然段的呼吸感与细节密度，适合作为示范段落。",
					"第三段补足环境远景：山岚沿着湿滑的青瓦屋脊缓慢移动，远处的钟声隔着细密的雨帘沉沉传来，句子长短错落而有余韵，便于校验自动挑选与去重合并。",
					"第四段也是超过六十个字的完整自然段，用于验证自动挑选只取最多三段且优先选取长度适中的代表性段落，不会超出文风示范条数上限。",
				],
			},
			MAX_CANON_STYLE_EXEMPLARS,
		);
		expect(picked).toHaveLength(MAX_CANON_STYLE_EXEMPLARS);
		expect(picked[0]?.chapterOrdinal).toBe(1);
		expect(picked[0]?.paragraphIndex).toBe(2);

		const merged = mergeStyleExemplars(
			["已有示范一"],
			[
				picked[0]?.text ?? "",
				picked[0]?.text ?? "",
				"已有示范一",
				picked[1]?.text ?? "",
				picked[2]?.text ?? "",
			],
		);
		expect(merged.addedCount).toBe(3);
		expect(merged.duplicateCount).toBe(2);
		expect(merged.trimmedCount).toBe(1);
		expect(merged.next).toHaveLength(MAX_CANON_STYLE_EXEMPLARS);
	});

	it("CanonBook 源码包含「摘录为文风示范」、去重写入与撤回入口", () => {
		const source = readFileSync(
			resolve(__dirname, "../src/v4/CanonBook.tsx"),
			"utf8",
		);
		expect(source).toContain('data-testid="canon-style-exemplars"');
		expect(source).toContain("摘录为文风示范");
		expect(source).toContain("updateWritingExemplars");
		expect(source).toContain("撤回上次写入");
	});
});

describe("Wave 9C：划选直接配图与舞台快捷换装", () => {
	it("纯文模式未传 onIllustrate 时绝不渲染配图按钮；启用 visual-stage 时展示「为选中段落配图」", () => {
		const target = {
			nodeId: "n-1",
			quote: "她撑开油纸伞走入细雨。",
			range: { start: 0, end: 11 },
			top: 160,
			bottom: 184,
			left: 80,
		};
		const textOnlyHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={target}
				disabled={false}
				initialMoreOpen={true}
				onChoose={noop}
				onDismiss={noop}
			/>,
		);
		expect(textOnlyHtml).not.toContain("为选中段落配图");

		const visualHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={target}
				disabled={false}
				initialMoreOpen={true}
				onChoose={noop}
				onIllustrate={noopAsyncBool}
				onDismiss={noop}
			/>,
		);
		expect(visualHtml).toContain("为选中段落配图");

		const busyHtml = renderToStaticMarkup(
			<SelectionRewritePopover
				selection={target}
				disabled={false}
				initialMoreOpen={true}
				onChoose={noop}
				onIllustrate={noopAsyncBool}
				illustrating={true}
				onDismiss={noop}
			/>,
		);
		expect(busyHtml).toContain("配图中…");
	});

	it("extractSelectionImageScene 优先取完整自然段并安全剥离元标签与截断至 500 字以内", () => {
		const raw = [
			"<thinking>先整理人物动线</thinking>",
			"林雪推开木门，檐下的雨线顺着油纸伞边缘滑落，青石板泛起冷光。",
			"",
			"陈伯在廊下点亮风灯，抬头看向雨幕深处的渡口。",
		].join("\n");
		const start = raw.indexOf("檐下的雨线");
		const end = start + "檐下的雨线顺着油纸伞边缘滑落".length;
		const extracted = extractSelectionImageScene(raw, {
			quote: raw.slice(start, end),
			range: { start, end },
		});
		expect(extracted.paragraphIndex).toBe(1);
		expect(extracted.scene).toContain("林雪推开木门");
		expect(extracted.scene).not.toContain("先整理人物动线");

		const chars = pickSelectionImageCharacters(extracted.scene, [
			"林雪",
			"陈伯",
			"林雪",
		]);
		expect(chars).toEqual(["林雪"]);

		// 超长自然段回退至选区片段并严格 <= 500 字
		const hugePara = `开头。${"青石巷深处细雨绵绵，灯笼摇曳。".repeat(60)}`;
		const qStart = hugePara.indexOf("青石巷");
		const longExtracted = extractSelectionImageScene(hugePara, {
			quote: hugePara.slice(qStart, qStart + 40),
			range: { start: qStart, end: qStart + 40 },
		});
		expect(longExtracted.scene.length).toBeLessThanOrEqual(500);
		expect(longExtracted.scene).toContain("青石巷");
	});

	it("StageModeView 为多套服装角色渲染快捷换装选择器，单套服装角色保持静态展示，锁定服装时禁用切换", () => {
		const outfits = sampleOutfits();
		expect(outfitsForStageCharacter(outfits, "林雪")).toHaveLength(2);
		expect(outfitsForStageCharacter(outfits, "陈伯")).toHaveLength(1);
		expect(
			resolveStageOutfitSelection("行旅披风", outfits.slice(0, 2)),
		).toEqual({
			value: "行旅披风",
			customOption: "行旅披风",
		});

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<StageModeView
					storyId="s1"
					dockTick={0}
					hasWorkflows={true}
					onClose={noop}
					initialCompact={false}
					initialStage={sampleStage()}
					initialOutfits={outfits}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('aria-label="切换林雪的服装"');
		expect(html).toContain('data-testid="stage-outfit-select-林雪"');
		expect(html).toContain("日常青衫");
		expect(html).toContain("雨夜蓑衣");
		// 仅有一套服装的陈伯保持静态展示，不强塞下拉框
		expect(html).not.toContain('aria-label="切换陈伯的服装"');
		expect(html).toContain("<dd>粗布棉袄</dd>");

		// 服装被锁定时选择器置灰并提示原因
		const baseStage = sampleStage();
		const firstChar = baseStage.characters[0];
		expect(firstChar).toBeDefined();
		const lockedHtml = renderToStaticMarkup(
			<MemoryRouter>
				<StageModeView
					storyId="s1"
					dockTick={0}
					hasWorkflows={true}
					onClose={noop}
					initialCompact={false}
					initialStage={sampleStage({
						characters:
							firstChar === undefined
								? []
								: [{ ...firstChar, lockedFields: ["outfit"] }],
					})}
					initialOutfits={outfits}
				/>
			</MemoryRouter>,
		);
		expect(lockedHtml).toContain("disabled");
		expect(lockedHtml).toContain("该角色在视觉档案中已锁定服装");
	});
});

describe("Wave 9C：PlayFloorList 拆解为 FloorRow 与 FloorActionDialogs 零回归", () => {
	it("PlayFloorList 保持 MemoUserFloorRow 与 MemoAssistantFloorRow 的 memo 导出兼容", () => {
		const memoSym = Symbol.for("react.memo");
		expect(PlayFloorListModule.MemoUserFloorRow).toBe(MemoUserFloorRow);
		expect(PlayFloorListModule.MemoAssistantFloorRow).toBe(
			MemoAssistantFloorRow,
		);
		expect(
			(PlayFloorListModule.MemoUserFloorRow as { $$typeof?: symbol }).$$typeof,
		).toBe(memoSym);
		expect(
			(PlayFloorListModule.MemoAssistantFloorRow as { $$typeof?: symbol })
				.$$typeof,
		).toBe(memoSym);
	});

	it("FloorRow 保持用户/助手楼层 DOM、菜单 ARIA 角色与内嵌改写表单零回归", () => {
		const actions = sampleRowActions();
		const userNode: StoryPath["nodes"][number] = {
			id: "u-1",
			storyId: "s1",
			parentId: "root",
			role: "user",
			raw: "推开木门走进雨幕。",
			createdAt: "2026-12-07T00:00:00.000Z",
			images: [],
		};
		const userHtml = renderToStaticMarkup(
			<MemoUserFloorRow
				storyId="s1"
				node={userNode}
				meta={{
					nodeId: "u-1",
					role: "user",
					no: 2,
					cost: null,
					notes: [],
					slate: null,
				}}
				siblingIds={["u-1"]}
				busy={false}
				showGenerateReply={true}
				menuOpen={true}
				touched={false}
				checkpoint={{
					label: "门前抉择",
					createdAt: "2026-12-07T00:00:00.000Z",
				}}
				deferred={false}
				actions={actions}
			/>,
		);
		expect(userHtml).toContain('id="floor-u-1"');
		expect(userHtml).toContain("★ 标记 · 门前抉择");
		expect(userHtml).toContain("生成回复");
		expect(userHtml).toContain('role="menu"');
		expect(userHtml).toContain("从这里分叉为新故事");

		const assistantNode: StoryPath["nodes"][number] = {
			id: "a-1",
			storyId: "s1",
			parentId: "u-1",
			role: "assistant",
			raw: "檐下细雨沙沙作响。",
			createdAt: "2026-12-07T00:00:00.000Z",
			images: [],
		};
		const meta: StoryFloorsView["floors"][number] = {
			nodeId: "a-1",
			role: "assistant",
			no: 3,
			cost: null,
			notes: [],
			slate: { scene: 2, change: "入夜", present: ["林雪"] },
		};
		const assistantHtml = renderToStaticMarkup(
			<MemoAssistantFloorRow
				storyId="s1"
				node={assistantNode}
				meta={meta}
				parsedItems={[{ kind: "text", text: "檐下细雨沙沙作响。" }]}
				frame={undefined}
				siblingIds={["a-1"]}
				busy={false}
				isLastAssistant={true}
				lastRef={undefined}
				statusOn={true}
				visualStageEnabled={true}
				workflows={[]}
				sandboxData={null}
				headNodeId="a-1"
				headRevision={1}
				menuOpen={true}
				touched={false}
				isBookmarked={true}
				isJumped={false}
				isNotesOpen={false}
				isHiddenRevealed={false}
				isRawView={false}
				isOrganizing={false}
				imageHintText={null}
				whyOpen={false}
				activeUndoKey={null}
				activeFix={{
					nodeId: "a-1",
					quote: "檐下细雨",
					mode: "replace",
					persistWill: false,
				}}
				fixText="改成暴雨"
				fixBusy={false}
				ttsActive={false}
				ttsActiveParagraph={null}
				ttsStatus={null}
				ttsSpeakers={undefined}
				deferred={false}
				actions={actions}
			/>,
		);
		expect(assistantHtml).toContain("第 2 场");
		expect(assistantHtml).toContain("★ 标记");
		expect(assistantHtml).toContain("画这一幕");
		expect(assistantHtml).toContain('class="fixbox"');
		expect(assistantHtml).toContain("只改这一段");
	});

	it("FloorActionDialogs 渲染命名存档点、分叉独立故事与截断续写确认表单", () => {
		const fixHtml = renderToStaticMarkup(
			<FloorFixForm
				nodeRaw="第一句。第二句。"
				activeFix={{
					nodeId: "a-1",
					quote: "第一句。",
					mode: "truncate_continue",
					persistWill: true,
				}}
				fixText="往悬疑方向展开"
				fixBusy={false}
				onChangeFix={noop}
				onChangeFixText={noop}
				onSubmit={noop}
			/>,
		);
		expect(fixHtml).toContain('aria-label="从此处截断续写"');
		expect(fixHtml).toContain("截断并续写");

		const dialogsHtml = renderToStaticMarkup(
			<FloorActionDialogs
				checkpointDraft={{
					nodeId: "a-1",
					floorNo: 3,
					label: "入夜存档",
					existing: true,
					busy: false,
					error: null,
				}}
				onChangeCheckpointLabel={noop}
				onCloseCheckpoint={noop}
				onSubmitCheckpoint={noop}
				onRemoveCheckpoint={noop}
				forkDraft={{
					nodeId: "a-1",
					floorNo: 3,
					title: "雾渡记（第 3 楼分支）",
					busy: false,
					error: null,
					result: null,
				}}
				onChangeForkTitle={noop}
				onCloseFork={noop}
				onConfirmFork={noop}
			/>,
		);
		expect(dialogsHtml).toContain('role="dialog"');
		expect(dialogsHtml).toContain('aria-label="管理命名存档点"');
		expect(dialogsHtml).toContain("取消存档点");
		expect(dialogsHtml).toContain('aria-label="从这里分叉为新故事"');
		expect(dialogsHtml).toContain("确认分叉");
	});
});
