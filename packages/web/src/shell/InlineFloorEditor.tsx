import type { StoryPathNode } from "@dramaticer/protocol";
import { memo, useState } from "react";
import { NEXT_TESTIDS } from "./testids";

export interface InlineFloorEditorProps {
	readonly node: StoryPathNode;
	readonly onSave: (node: StoryPathNode, nextText: string) => void;
	readonly onCancel: () => void;
}

/**
 * 单楼内联编辑器（深模块 + 键控生命周期）：
 * - 以 `key={node.id}` 挂载，草稿状态由本组件独占，根除清空回弹与跨楼草稿泄漏；
 * - 按键重绘严格隔离在本组件内，不触发外层 `React.memo(NextFloorList)` 与兄弟楼层重绘；
 * - 保存仍经由 `onSave` 创建新兄弟版本，严守楼层原文不可变（I4）。
 */
export const InlineFloorEditor = memo(function InlineFloorEditor({
	node,
	onSave,
	onCancel,
}: InlineFloorEditorProps) {
	const [draft, setDraft] = useState(node.raw);
	const trimmed = draft.trim();

	return (
		<div className="next-stack">
			<textarea
				className="next-textarea"
				rows={5}
				value={draft}
				onChange={(event) => setDraft(event.target.value)}
				data-testid={NEXT_TESTIDS.floorInlineEditor}
			/>
			<div className="next-row">
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={trimmed.length === 0}
					data-testid={NEXT_TESTIDS.floorInlineSaveBtn}
					onClick={() => {
						if (trimmed.length > 0) onSave(node, trimmed);
					}}
				>
					保存为新版本
				</button>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					data-testid={NEXT_TESTIDS.floorInlineCancelBtn}
					onClick={onCancel}
				>
					取消
				</button>
			</div>
		</div>
	);
});
