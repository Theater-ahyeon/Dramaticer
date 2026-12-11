import type { RerollReason } from "@dramaticer/core";
import type { StoryFloorsView } from "@dramaticer/protocol";

export interface FloorMarginNotesProps {
	readonly nodeId: string;
	readonly meta: StoryFloorsView["floors"][number] | undefined;
	readonly isNotesOpen: boolean;
	readonly isLastAssistant: boolean;
	readonly busy: boolean;
	readonly activeUndoKey: string | null;
	readonly onToggleNotes: (nodeId: string) => void;
	readonly onSetUndoFor: (key: string | null) => void;
	readonly onUndo: (nodeId: string, rewrite: boolean) => void;
	readonly onStartFix: (nodeId: string) => void;
	readonly onReroll: (
		reason: RerollReason | null,
		label: string,
		targetNodeId?: string,
	) => void;
}

/** 楼层右侧边栏批注（侧边记录开启时展示楼层号、导演安排、状态记录与一致性提醒）。 */
export function FloorMarginNotes({
	nodeId,
	meta,
	isNotesOpen,
	isLastAssistant,
	busy,
	activeUndoKey,
	onToggleNotes,
	onSetUndoFor,
	onUndo,
	onStartFix,
	onReroll,
}: FloorMarginNotesProps) {
	return (
		<aside className={isNotesOpen ? "notes open" : "notes"}>
			<span className="fno">第 {meta?.no ?? "?"} 楼</span>
			{(meta?.notes ?? []).length > 0 ? (
				<button
					type="button"
					className="nmark"
					aria-expanded={isNotesOpen}
					title="展开或收起本楼侧边记录"
					onClick={() => onToggleNotes(nodeId)}
				>
					侧边记录 {meta?.notes.length}
				</button>
			) : null}
			{(meta?.notes ?? []).map((note, index) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: 批注没有稳定的 id
					key={index}
					className={note.tone === "gold" ? "note gold" : "note"}
				>
					<b>{note.title}</b>
					{note.text}
					{note.undoLineId === undefined ? null : (
						<>
							<br />
							{activeUndoKey === `${nodeId}:${index}` ? (
								<span className="undo-choice">
									<button
										type="button"
										disabled={busy}
										onClick={() => onUndo(nodeId, false)}
									>
										仅撤回
									</button>
									{isLastAssistant ? (
										<button
											type="button"
											disabled={busy}
											onClick={() => onUndo(nodeId, true)}
										>
											撤回并重写
										</button>
									) : null}
									<button
										type="button"
										disabled={busy}
										onClick={() => onSetUndoFor(null)}
									>
										取消
									</button>
								</span>
							) : (
								<button
									type="button"
									disabled={busy}
									onClick={() => onSetUndoFor(`${nodeId}:${index}`)}
								>
									撤回
								</button>
							)}
						</>
					)}
					{note.hintAction === undefined ? null : (
						<>
							<br />
							<span className="undo-choice">
								<button
									type="button"
									disabled={busy}
									onClick={() => onStartFix(nodeId)}
								>
									局部改写
								</button>
								<button
									type="button"
									disabled={busy}
									onClick={() =>
										onReroll(
											note.hintAction?.kind === "suspectedOoc"
												? "off-character"
												: "ignored-instruction",
											note.hintAction?.reason ?? "修改本楼问题",
											nodeId,
										)
									}
								>
									按此原因重写
								</button>
							</span>
						</>
					)}
				</div>
			))}
		</aside>
	);
}
