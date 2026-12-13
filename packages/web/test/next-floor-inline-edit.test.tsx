import type { StoryPathNode } from "@dramaticer/protocol";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import {
	NextFloorList,
	type NextFloorListProps,
} from "../src/shell/NextFloorList";
import { NextMobileFloorSheet } from "../src/shell/NextPlayMenus";
import { NEXT_TESTIDS } from "../src/shell/testids";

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

		const view = render(
			<NextFloorList
				{...makeListProps({
					onStartInlineEdit,
					onSaveInlineEdit,
					onCancelInlineEdit,
				})}
			/>,
		);

		// 桌面端双击正文进入编辑态
		const body1 = screen.getByTestId(
			`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`,
		).children[0];
		expect(body1).toBeDefined();
		if (body1) fireEvent.doubleClick(body1);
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
		const editor1 = screen.getByTestId(
			NEXT_TESTIDS.floorInlineEditor,
		) as HTMLTextAreaElement;
		expect(editor1.value).toBe(FLOOR_1.raw);

		// 清空与纯空白：绝不回弹 FLOOR_1.raw，且保存按钮禁用 + 点击无副作用
		fireEvent.change(editor1, { target: { value: "" } });
		expect(editor1.value).toBe("");
		const saveBtn = screen.getByTestId(
			NEXT_TESTIDS.floorInlineSaveBtn,
		) as HTMLButtonElement;
		expect(saveBtn.disabled).toBe(true);
		fireEvent.click(saveBtn);
		expect(onSaveInlineEdit).not.toHaveBeenCalled();

		fireEvent.change(editor1, { target: { value: "   \n\t  " } });
		expect(editor1.value).toBe("   \n\t  ");
		expect(saveBtn.disabled).toBe(true);
		fireEvent.click(saveBtn);
		expect(onSaveInlineEdit).not.toHaveBeenCalled();

		// 写入未保存草稿后切换到 FLOOR_2，再点击取消后重开 FLOOR_1：绝不泄漏旧草稿
		fireEvent.change(editor1, { target: { value: "第一楼未保存草稿" } });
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
		const editor2 = screen.getByTestId(
			NEXT_TESTIDS.floorInlineEditor,
		) as HTMLTextAreaElement;
		expect(editor2.value).toBe(FLOOR_2.raw);

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.floorInlineCancelBtn));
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
		const reopened = screen.getByTestId(
			NEXT_TESTIDS.floorInlineEditor,
		) as HTMLTextAreaElement;
		expect(reopened.value).toBe(FLOOR_1.raw);
		fireEvent.change(reopened, { target: { value: "  第一楼修订版本  " } });
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.floorInlineSaveBtn));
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
		render(<NextFloorList {...stableProps} />);

		const initialMetaReads = getMetaSpy.mock.calls.length;
		expect(initialMetaReads).toBe(2);
		const editor = screen.getByTestId(NEXT_TESTIDS.floorInlineEditor);
		fireEvent.change(editor, { target: { value: "打字测试 1" } });
		fireEvent.change(editor, { target: { value: "打字测试 12" } });
		fireEvent.change(editor, { target: { value: "打字测试 123" } });

		// 键入 3 次，外层 NextFloorList 与兄弟楼层零重绘（metaMap.get 次数零增长）
		expect(getMetaSpy.mock.calls.length).toBe(initialMetaReads);
	});

	it("移动端长按弹层提供「编辑本楼」，编辑态屏蔽长按，onTouchCancel 与卸载正确清理长按计时器", () => {
		vi.useFakeTimers();
		const onStartInlineEdit = vi.fn();
		const onSaveInlineEdit = vi.fn();

		const view = render(
			<NextFloorList
				{...makeListProps({
					isMobile: true,
					onStartInlineEdit,
					onSaveInlineEdit,
				})}
			/>,
		);

		const floor1El = screen.getByTestId(
			`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`,
		);

		// 1. onTouchCancel 取消已武装的长按计时器
		fireEvent.touchStart(floor1El);
		fireEvent.touchCancel(floor1El);
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.queryByTestId(NEXT_TESTIDS.mobileFloorSheet)).toBeNull();

		// 2. 完整长按打开抽屉 -> 点击「编辑本楼」触发 onStartInlineEdit 并关闭抽屉
		fireEvent.touchStart(floor1El);
		act(() => {
			vi.advanceTimersByTime(460);
		});
		const editBtn = screen.getByTestId(NEXT_TESTIDS.mobileFloorEditBtn);
		expect(editBtn.textContent).toBe("编辑本楼");
		fireEvent.click(editBtn);
		expect(onStartInlineEdit).toHaveBeenCalledWith(FLOOR_1);
		expect(screen.queryByTestId(NEXT_TESTIDS.mobileFloorSheet)).toBeNull();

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
		fireEvent.touchStart(
			screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_1.id}`),
		);
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.queryByTestId(NEXT_TESTIDS.mobileFloorSheet)).toBeNull();

		// 4. 卸载时清理未触发的计时器
		fireEvent.touchStart(
			screen.getByTestId(`${NEXT_TESTIDS.floorItemPrefix}${FLOOR_2.id}`),
		);
		view.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("NextMobileFloorSheet 仅在传入 onStartInlineEdit 时渲染「编辑本楼」按钮（向后兼容契约）", () => {
		render(
			<NextMobileFloorSheet
				node={FLOOR_1}
				onClose={vi.fn()}
				onAction={vi.fn()}
			/>,
		);
		expect(screen.queryByTestId(NEXT_TESTIDS.mobileFloorEditBtn)).toBeNull();
	});
});
