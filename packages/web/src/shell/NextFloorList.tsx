import type { FloorMetaView, StoryPathNode } from "@dramaticer/protocol";
import {
	type MouseEvent,
	type TouchEvent,
	memo,
	useRef,
	useState,
} from "react";
import {
	type CompiledEntityMatcher,
	type EntityTextMatch,
	segmentTextWithEntities,
} from "../lib/entity-matcher";
import { hitTestEntityAtPoint, snapToSentenceRange } from "./entity-hit-test";
import type { StageLayoutMode } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

export const REPLACE_QUICK_CHIPS = ["去套话", "更克制", "加动作"] as const;

export interface ReplaceSessionState {
	readonly nodeId: string;
	readonly start: number;
	readonly end: number;
	readonly oldQuote: string;
	readonly instruction: string;
	readonly previewNew: string | null;
	readonly pending: boolean;
	readonly truncatedPending: boolean;
}

export interface NextFloorListProps {
	readonly nodes: readonly StoryPathNode[];
	readonly floorMetaById: ReadonlyMap<string, FloorMetaView>;
	readonly entityMatcher: CompiledEntityMatcher;
	readonly entityUnderlines: boolean;
	readonly stageMode: StageLayoutMode;
	readonly userAvatarUrl: string | null;
	readonly isMobile: boolean;
	readonly focusedNodeId: string | null;
	readonly inlineEditNodeId: string | null;
	readonly replaceSession: ReplaceSessionState | null;
	readonly onFocusNode: (nodeId: string) => void;
	readonly onEntityClick: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void;
	readonly onOpenVersions: (node: StoryPathNode) => void;
	readonly onRerollLast: (node: StoryPathNode) => void;
	readonly onAddCandidate: (node: StoryPathNode) => void;
	readonly onStartInlineEdit: (node: StoryPathNode) => void;
	readonly onSaveInlineEdit: (node: StoryPathNode, nextText: string) => void;
	readonly onCancelInlineEdit: () => void;
	readonly onStartReplace: (
		node: StoryPathNode,
		range: {
			readonly start: number;
			readonly end: number;
			readonly quote: string;
		},
		truncated?: boolean,
	) => void;
	readonly onUpdateReplaceInstruction: (instruction: string) => void;
	readonly onRunReplacePreview: () => void;
	readonly onAdoptReplace: () => void;
	readonly onCancelReplace: () => void;
	readonly onLongPressAction: (
		node: StoryPathNode,
		action: "entities" | "replace" | "lock" | "fork" | "copy" | "continue",
	) => void;
}

function renderProseText(
	text: string,
	entityUnderlines: boolean,
	entityMatcher: CompiledEntityMatcher,
	onEntityClick: NextFloorListProps["onEntityClick"],
) {
	if (!entityUnderlines || entityMatcher.size === 0) {
		return text;
	}
	const segments = segmentTextWithEntities(text, entityMatcher);
	return segments.map((seg) =>
		seg.kind === "text" ? (
			<span key={`t-${seg.start}-${seg.end}`}>{seg.text}</span>
		) : (
			<button
				key={`e-${seg.match.entityId}-${seg.match.start}`}
				type="button"
				className="next-entity-mark"
				style={{
					border: 0,
					background: "transparent",
					padding: 0,
					font: "inherit",
					color: "inherit",
				}}
				onClick={(event) => {
					event.stopPropagation();
					onEntityClick(seg.match, { x: event.clientX, y: event.clientY });
				}}
			>
				{seg.match.matchedText}
			</button>
		),
	);
}

/**
 * 隔离正文楼层列表（U2 / U3 / U7 / U8 / U12 / X9）：
 * - `React.memo` 隔离：写作台打字 50 字零重绘；
 * - 每楼挂 `content-visibility: auto; contain-intrinsic-size: auto 180px`（500 楼 60fps 零 CLS）；
 * - 历史楼零 chrome，仅多版本楼挂 44px `‹i/n›`；仅末楼保留一行动作线；
 * - 实体下划线默认关（零预包裹 DOM），点击正文时按需 `caretPositionFromPoint` 命中测试（X9）。
 */
export const NextFloorList = memo(function NextFloorList({
	nodes,
	floorMetaById,
	entityMatcher,
	entityUnderlines,
	stageMode,
	userAvatarUrl,
	isMobile,
	focusedNodeId,
	inlineEditNodeId,
	replaceSession,
	onFocusNode,
	onEntityClick,
	onOpenVersions,
	onRerollLast,
	onAddCandidate,
	onStartInlineEdit,
	onSaveInlineEdit,
	onCancelInlineEdit,
	onStartReplace,
	onUpdateReplaceInstruction,
	onRunReplacePreview,
	onAdoptReplace,
	onCancelReplace,
	onLongPressAction,
}: NextFloorListProps) {
	const [editDraft, setEditDraft] = useState("");
	const [sheetNode, setSheetNode] = useState<StoryPathNode | null>(null);
	const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearLongPress = () => {
		if (pressTimerRef.current !== null) {
			clearTimeout(pressTimerRef.current);
			pressTimerRef.current = null;
		}
	};

	const handleTouchStart =
		(node: StoryPathNode) => (_event: TouchEvent<HTMLElement>) => {
			if (!isMobile) return;
			clearLongPress();
			pressTimerRef.current = setTimeout(() => {
				pressTimerRef.current = null;
				setSheetNode(node);
			}, 450);
		};

	const handleBodyClick =
		(node: StoryPathNode) => (event: MouseEvent<HTMLDivElement>) => {
			onFocusNode(node.id);
			// X9：实体下划线关闭时通过按需命中测试查实体；点击空白处不弹出任何内容（U2）。
			if (!entityUnderlines && entityMatcher.size > 0) {
				const hit = hitTestEntityAtPoint(
					event.clientX,
					event.clientY,
					entityMatcher,
				);
				if (hit !== null) {
					onEntityClick(hit, { x: event.clientX, y: event.clientY });
				}
			}
		};

	const handleBodyDoubleClick = (node: StoryPathNode) => () => {
		if (isMobile) return;
		setEditDraft(node.raw);
		onStartInlineEdit(node);
	};

	const handleSelectionReplace = (node: StoryPathNode) => {
		const raw = node.raw;
		const sel = typeof window !== "undefined" ? window.getSelection() : null;
		const selectedText = sel?.toString().trim() ?? "";
		if (selectedText.length > 0) {
			const idx = raw.indexOf(selectedText);
			if (idx >= 0) {
				const snapped = snapToSentenceRange(
					raw,
					idx,
					idx + selectedText.length,
				);
				onStartReplace(node, snapped, false);
				return;
			}
		}
		// 无显式选区时默认吸附末句。
		const snapped = snapToSentenceRange(
			raw,
			Math.max(0, raw.length - 12),
			raw.length,
		);
		onStartReplace(node, snapped, false);
	};

	return (
		<div data-testid={NEXT_TESTIDS.floorList}>
			{nodes.map((node, index) => {
				const isLast = index === nodes.length - 1;
				const siblingCount = node.candidateCount ?? 1;
				const siblingIdx = node.candidateIndex ?? 1;
				const meta = floorMetaById.get(node.id);
				const isEditing = inlineEditNodeId === node.id;
				const isReplacing = replaceSession?.nodeId === node.id;
				const locationHint =
					meta?.slate?.change ?? meta?.notes[0]?.title ?? null;

				return (
					<article
						key={node.id}
						className="next-floor"
						data-role={node.role}
						data-focused={focusedNodeId === node.id ? "true" : undefined}
						data-testid={`${NEXT_TESTIDS.floorItemPrefix}${node.id}`}
						onTouchStart={handleTouchStart(node)}
						onTouchEnd={clearLongPress}
						onTouchMove={clearLongPress}
					>
						{stageMode === "theater" ? (
							<div className="next-floor-head">
								{node.role === "user" && userAvatarUrl ? (
									<img src={userAvatarUrl} alt="" className="next-avatar-sm" />
								) : null}
								<span>{node.role === "user" ? "你" : "叙事"}</span>
							</div>
						) : null}

						{isEditing ? (
							<div className="next-stack">
								<textarea
									className="next-textarea"
									rows={5}
									value={editDraft || node.raw}
									onChange={(event) => setEditDraft(event.target.value)}
									data-testid={NEXT_TESTIDS.floorInlineEditor}
								/>
								<div className="next-row">
									<button
										type="button"
										className="next-btn next-btn-primary"
										data-testid={NEXT_TESTIDS.floorInlineSaveBtn}
										onClick={() => {
											const text = (editDraft || node.raw).trim();
											if (text) onSaveInlineEdit(node, text);
										}}
									>
										保存为新版本
									</button>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										data-testid={NEXT_TESTIDS.floorInlineCancelBtn}
										onClick={onCancelInlineEdit}
									>
										取消
									</button>
								</div>
							</div>
						) : (
							<div
								className="next-floor-body"
								onClick={handleBodyClick(node)}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !isMobile) {
										onFocusNode(node.id);
									}
								}}
								onDoubleClick={handleBodyDoubleClick(node)}
							>
								<span>
									{renderProseText(
										node.raw,
										entityUnderlines,
										entityMatcher,
										onEntityClick,
									)}
								</span>
								{/* U3：历史楼零 chrome，仅多版本楼挂 44px ‹2/3› 微标 */}
								{siblingCount > 1 ? (
									<button
										type="button"
										className="next-swipe-badge"
										aria-label={`切换版本，当前第 ${siblingIdx} 个，共 ${siblingCount} 个`}
										data-testid={`${NEXT_TESTIDS.floorSwipeBadgePrefix}${node.id}`}
										onClick={(event) => {
											event.stopPropagation();
											onOpenVersions(node);
										}}
									>
										‹{siblingIdx}/{siblingCount}›
									</button>
								) : null}
							</div>
						)}

						{/* U12：REPLACE 原位 diff 与快捷意图片 */}
						{isReplacing && replaceSession ? (
							<div
								className="next-replace-box"
								data-testid={NEXT_TESTIDS.replaceInlineBar}
							>
								{replaceSession.truncatedPending ? (
									<span
										className="next-badge next-badge-accent"
										data-testid={NEXT_TESTIDS.floorTruncatedBadge}
									>
										本楼状态待落定
									</span>
								) : null}
								<div>
									<del
										className="next-replace-old"
										data-testid={NEXT_TESTIDS.replaceDiffOld}
									>
										{replaceSession.oldQuote}
									</del>
									{replaceSession.previewNew !== null ? (
										<>
											{" "}
											<ins
												className="next-replace-new"
												data-testid={NEXT_TESTIDS.replaceDiffNew}
											>
												{replaceSession.previewNew}
											</ins>
										</>
									) : null}
								</div>
								<div className="next-row">
									{REPLACE_QUICK_CHIPS.map((chip) => (
										<button
											key={chip}
											type="button"
											className="next-btn"
											data-testid={`${NEXT_TESTIDS.replaceChipPrefix}${chip}`}
											onClick={() => onUpdateReplaceInstruction(chip)}
										>
											{chip}
										</button>
									))}
								</div>
								<div className="next-row">
									<input
										type="text"
										className="next-input"
										style={{ flex: 1 }}
										placeholder="输入局部改写要求（已自动吸附至整句）"
										value={replaceSession.instruction}
										onChange={(event) =>
											onUpdateReplaceInstruction(event.target.value)
										}
									/>
									<button
										type="button"
										className="next-btn"
										disabled={replaceSession.pending}
										data-testid={NEXT_TESTIDS.replaceRedoBtn}
										onClick={onRunReplacePreview}
									>
										{replaceSession.pending ? "改写中…" : "重来"}
									</button>
									<button
										type="button"
										className="next-btn next-btn-primary"
										disabled={replaceSession.pending}
										data-testid={NEXT_TESTIDS.replaceAdoptBtn}
										onClick={onAdoptReplace}
									>
										采纳
									</button>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										data-testid={NEXT_TESTIDS.replaceCancelBtn}
										onClick={onCancelReplace}
									>
										Esc
									</button>
								</div>
							</div>
						) : null}

						{/* U3：只有末楼保留一行简洁动作线 */}
						{isLast && node.role === "assistant" && !isEditing ? (
							<div
								className="next-last-actions"
								data-testid={NEXT_TESTIDS.floorLastActionLine}
							>
								<button
									type="button"
									className="next-btn next-btn-ghost"
									data-testid={NEXT_TESTIDS.floorRerollBtn}
									onClick={() => onRerollLast(node)}
								>
									重写 ▾
								</button>
								<span>·</span>
								<button
									type="button"
									className="next-btn next-btn-ghost"
									data-testid={NEXT_TESTIDS.floorAddCandidateBtn}
									onClick={() => onAddCandidate(node)}
								>
									新增版本
								</button>
								{!isMobile ? (
									<>
										<span>·</span>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											onClick={() => handleSelectionReplace(node)}
										>
											划选改写
										</button>
									</>
								) : null}
								{locationHint ? (
									<>
										<span>｜</span>
										<span>{locationHint}</span>
									</>
								) : null}
							</div>
						) : null}
					</article>
				);
			})}

			{/* U2：手机端长按楼层底部半屏抽屉 */}
			{sheetNode !== null ? (
				<div
					className="next-workbench-backdrop"
					onClick={(event) => {
						if (event.target === event.currentTarget) setSheetNode(null);
					}}
					onKeyDown={(event) => {
						if (event.key === "Escape") setSheetNode(null);
					}}
				>
					<dialog
						open
						aria-modal="true"
						aria-label="楼层动作菜单"
						className="next-sheet"
						data-testid={NEXT_TESTIDS.mobileFloorSheet}
					>
						<strong>本楼动作</strong>
						{(
							[
								["entities", "查本段实体"],
								["replace", "局部改写"],
								["lock", "锁为事实"],
								["fork", "分支"],
								["copy", "复制"],
								["continue", "从此处续写"],
							] as const
						).map(([action, label]) => (
							<button
								key={action}
								type="button"
								className="next-btn"
								onClick={() => {
									const target = sheetNode;
									setSheetNode(null);
									onLongPressAction(target, action);
								}}
							>
								{label}
							</button>
						))}
					</dialog>
				</div>
			) : null}
		</div>
	);
});
