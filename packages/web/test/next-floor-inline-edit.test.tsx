import type { StoryPathNode } from "@dramaticer/protocol";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import {
	NextFloorList,
	type NextFloorListProps,
} from "../src/shell/NextFloorList";
import { NextMobileFloorSheet } from "../src/shell/NextPlayMenus";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	changeTextInput,
	findByTestId,
	firePropEvent,
	reactProps,
	renderMiniDom,
	requireByTestId,
} from "./helpers/mini-dom";

const FLOOR_1: StoryPathNode = {
	id: "node-1",
	storyId: "story-inline-edit",
	parentId: null,
	role: "assistant",
	raw: "第一楼原文：月色落进回廊。",
	createdAt: "2026-12-13T00:00:00Z",
	images: [],
};

const FLOOR_2: StoryPathNode = {
	id: "node-2",
	storyId: "story-inline-edit",
	parentId: "node-1",
	role: "user",
	raw: "第二楼原文：我推开木门。",
	createdAt: "2026-12-13T00:01:00Z",
	images: [],
};

function makeListProps(
	overrides: Partial<NextFloorListProps> = {},
): NextFloorListProps {
	return {
		storyId: "story-inline-edit",
		nodes: [FLOOR_1, FLOOR_2],
		active: true,
		stageMode: "book",
		isMobile: false,
		isStreaming: false,
		focusedNodeId: null,
		inlineEditNodeId: null,
		replaceSession: null,
		entityUnderlines: false,
		entityMatcher: compileEntityMatcher([]),
		floorMetaById: new Map(),
		floorRendersById: new Map(),
		sandboxPolicy: {
			allowedDomainGroups: { media: [], cdn: [], api: [] },
			allowDynamicEval: false,
			grantedCapabilities: [],
		},
		userAvatarUrl: null,
		onFocusNode: vi.fn(),
		onEntityClick: vi.fn(),
		onOpenVersions: vi.fn(),
		onSwitchCandidate: vi.fn(),
		onRerollLast: vi.fn(),
		onAddCandidate: vi.fn(),
		onRetractLast: vi.fn(),
		onStartInlineEdit: vi.fn(),
		onSaveInlineEdit: vi.fn(),
		onCancelInlineEdit: vi.fn(),
		onStartReplace: vi.fn(),
		onUpdateReplaceInstruction: vi.fn(),
		onRunReplacePreview: vi.fn(),
		onAdoptReplace: vi.fn(),
		onCancelReplace: vi.fn(),
		onLongPressAction: vi.fn(),
		...overrides,
	};
}

describe("NextFloorList & InlineFloorEditor 内联编辑、重绘隔离与移动端触控契约", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("清空输入绝不回弹原文、纯空白禁用保存、保存创建新版本且不改 node.raw（I4），切楼与取消重开零草稿泄漏", () => {
		const onStartInlineEdit = vi.fn();
		const onSaveInlineEdit = vi.fn();
		const onCancelInlineEdit = vi.fn();

		const view = renderMiniDom(
			<NextFloorList
				{...makeListProps({
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);

		// 桌面端双击正文进入编辑态
		const body1 = requireByTestId(
			view.dom.container,
			`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`,
		).children[0];
		expect(body1).toBeDefined();
		if (body1) firePropEvent(body1, "onDoubleClick");
		expect(onStartInlineEdit).toHaveBeenCalledWith(FLOOR_1);

		// 进入 FLOOR_1 编辑态
		view.rerender(
			<NextFloorList
				{...makeListProps({
					inlineEditNodeId: FLOOR_1.id,
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);
		const editor1 = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineEditor,
		);
		expect(reactProps(editor1).value).toBe(FLOOR_1.raw);

		// 清空与纯空白：绝不回弹 FLOOR_1.raw，且保存按钮禁用 + 点击无副作用
		changeTextInput(editor1, "");
		expect(reactProps(editor1).value).toBe("");
		const saveBtn = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineSaveBtn,
		);
		expect(reactProps(saveBtn).disabled).toBe(true);
		firePropEvent(saveBtn, "onClick");
		expect(onSaveInlineEdit).not.toHaveBeenCalled();

		changeTextInput(editor1, "   \n\t  ");
		expect(reactProps(editor1).value).toBe("   \n\t  ");
		expect(reactProps(saveBtn).disabled).toBe(true);
		firePropEvent(saveBtn, "onClick");
		expect(onSaveInlineEdit).not.toHaveBeenCalled();

		// 写入未保存草稿后切换到 FLOOR_2，再点击取消后重开 FLOOR_1：绝不泄漏旧草稿
		changeTextInput(editor1, "第一楼未保存草稿");
		view.rerender(
			<NextFloorList
				{...makeListProps({
					inlineEditNodeId: FLOOR_2.id,
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);
		const editor2 = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineEditor,
		);
		expect(reactProps(editor2).value).toBe(FLOOR_2.raw);

		const cancelBtn = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineCancelBtn,
		);
		firePropEvent(cancelBtn, "onClick");
		expect(onCancelInlineEdit).toHaveBeenCalledTimes(1);

		// 重开 FLOOR_1 并保存带首尾空白的修订稿：trim 后提交且原 FLOOR_1.raw 不可变
		view.rerender(
			<NextFloorList
				{...makeListProps({
					inlineEditNodeId: null,
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);
		view.rerender(
			<NextFloorList
				{...makeListProps({
					inlineEditNodeId: FLOOR_1.id,
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);
		const reopened = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineEditor,
		);
		expect(reactProps(reopened).value).toBe(FLOOR_1.raw);
		changeTextInput(reopened, "  第一楼修订版本  ");
		firePropEvent(
			requireByTestId(view.dom.container, NEXT_TESTIDS.floorInlineSaveBtn),
			"onClick",
		);
		expect(onSaveInlineEdit).toHaveBeenCalledWith(FLOOR_1, "第一楼修订版本");
		expect(FLOOR_1.raw).toBe("第一楼原文：月色落进回廊。");
	});

	it("InlineFloorEditor 打字重绘严格隔离，不触发外层 NextFloorList 重绘", () => {
		const metaMap = new Map();
		const getMetaSpy = vi.spyOn(metaMap, "get");
		const stableProps = makeListProps({
			inlineEditNodeId: FLOOR_1.id,
			floorMetaById: metaMap,
		});
		const view = renderMiniDom(<NextFloorList {...stableProps} />);

		const initialMetaReads = getMetaSpy.mock.calls.length;
		expect(initialMetaReads).toBe(2);
		const editor = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.floorInlineEditor,
		);
		changeTextInput(editor, "打字测试 1");
		changeTextInput(editor, "打字测试 12");
		changeTextInput(editor, "打字测试 123");

		// 键入 3 次，外层 NextFloorList 与兄弟楼层零重绘（metaMap.get 次数零增长）
		expect(getMetaSpy.mock.calls.length).toBe(initialMetaReads);
	});

	it("移动端长按弹层提供「编辑本楼」，编辑态屏蔽长按，onTouchCancel 与卸载正确清理长按计时器", () => {
		vi.useFakeTimers();
		const onStartInlineEdit = vi.fn();
		const onSaveInlineEdit = vi.fn();

		const view = renderMiniDom(
			<NextFloorList
				{...makeListProps({
					isMobile: true,
					onStartInlineEdit,
					onSaveInlineEdit,
				})}
			/>,
		);

		const floor1El = requireByTestId(
			view.dom.container,
			`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`,
		);

		// 1. onTouchCancel 取消已武装的长按计时器
		firePropEvent(floor1El, "onTouchStart");
		firePropEvent(floor1El, "onTouchCancel");
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(
			findByTestId(view.dom.container, NEXT_TESTIDS.mobileFloorSheet),
		).toBeNull();

		// 2. 完整长按打开抽屉 -> 点击「编辑本楼」触发 onStartInlineEdit 并关闭抽屉
		firePropEvent(floor1El, "onTouchStart");
		act(() => {
			vi.advanceTimersByTime(460);
		});
		const editBtn = requireByTestId(
			view.dom.container,
			NEXT_TESTIDS.mobileFloorEditBtn,
		);
		expect(editBtn.textContent).toBe("编辑本楼");
		firePropEvent(editBtn, "onClick");
		expect(onStartInlineEdit).toHaveBeenCalledWith(FLOOR_1);
		expect(
			findByTestId(view.dom.container, NEXT_TESTIDS.mobileFloorSheet),
		).toBeNull();

		// 3. 进入编辑态后长按同一楼层不劫持系统选词菜单
		view.rerender(
			<NextFloorList
				{...makeListProps({
					isMobile: true,
					inlineEditNodeId: FLOOR_1.id,
					onStartInlineEdit,
					onSaveInlineEdit,
				})}
			/>,
		);
		firePropEvent(
			requireByTestId(
				view.dom.container,
				`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`,
			),
			"onTouchStart",
		);
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(
			findByTestId(view.dom.container, NEXT_TESTIDS.mobileFloorSheet),
		).toBeNull();

		// 4. 卸载时清理未触发的计时器
		firePropEvent(
			requireByTestId(
				view.dom.container,
				`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_2.id}`,
			),
			"onTouchStart",
		);
		view.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("NextMobileFloorSheet 仅在传入 onStartInlineEdit 时渲染「编辑本楼」按钮（向后兼容契约）", () => {
		const view = renderMiniDom(
			<NextMobileFloorSheet
				node={FLOOR_1}
				onClose={vi.fn()}
				onAction={vi.fn()}
			/>,
		);
		expect(
			findByTestId(view.dom.container, NEXT_TESTIDS.mobileFloorEditBtn),
		).toBeNull();
	});
});
