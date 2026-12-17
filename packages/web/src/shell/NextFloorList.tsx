import type {
	FloorMetaView,
	FloorRenderView,
	NodeRegenerateRequest,
	StoryGreetingsView,
	StoryPathNode,
} from "@dramaticer/protocol";
import {
	type MouseEvent,
	type TouchEvent,
	memo,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import type {
	CompiledEntityMatcher,
	EntityTextMatch,
} from "../lib/entity-matcher";
import { ActionDisclosure } from "./ActionDisclosure";
import { InlineFloorEditor } from "./InlineFloorEditor";
import {
	NextFloorGreetingSwitcher,
	NextFloorSwipeInline,
	NextFloorTheaterHead,
	NextRerollReasonMenu,
} from "./NextFloorControls";
import {
	type FloorSandboxPolicy,
	NextFloorRichContent,
} from "./NextFloorRichContent";
import { NextFloorWindow, VIRTUAL_FLOOR_THRESHOLD } from "./NextFloorWindow";
import { NextMobileFloorSheet } from "./NextPlayMenus";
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
	readonly userDisplayName?: string | null;
	readonly assistantName?: string | null;
	readonly assistantAvatarUrl?: string | null;
	readonly speakerAvatars?: ReadonlyMap<string, string>;
	readonly greetings?: StoryGreetingsView | null;
	readonly greetingBusy?: boolean;
	readonly onChooseGreeting?: (index: number) => void;
	readonly isMobile: boolean;
	readonly focusedNodeId: string | null;
	readonly inlineEditNodeId: string | null;
	readonly replaceSession: ReplaceSessionState | null;
	readonly storyId?: string;
	readonly active?: boolean;
	readonly headNodeId?: string | null;
	readonly headRevision?: number;
	readonly isStreaming?: boolean;
	readonly floorRendersById?: ReadonlyMap<string, FloorRenderView>;
	readonly sandboxPolicy?: FloorSandboxPolicy;
	readonly onOpenDagAtNode?: (
		node: StoryPathNode,
		intent?: "inspect" | "compare" | "replay",
	) => void;
	readonly onFocusNode: (nodeId: string) => void;
	readonly onEntityClick: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void;
	readonly onEntityHover?: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void;
	readonly onEntityHoverLeave?: () => void;
	readonly onOpenVersions: (node: StoryPathNode) => void;
	readonly onSwitchCandidate?: (node: StoryPathNode, delta: -1 | 1) => void;
	readonly onChooseOption?: (nodeId: string, text: string) => void;
	readonly onSendMessage?: (text: string) => void;
	readonly onFillInput?: (text: string) => void;
	readonly onFloorsMutated?: () => void;
	readonly onRerollLast: (
		node: StoryPathNode,
		reason?: NodeRegenerateRequest["reason"],
		customReason?: string,
	) => void;
	readonly onAddCandidate: (node: StoryPathNode) => void;
	readonly onRetractLast?: (node: StoryPathNode) => void;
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

/** 隔离正文楼层列表：支持第 0 楼开场白切换、末楼带原因重写菜单、剧场模式真名与头像、千楼虚拟滚动。 */
export const NextFloorList = memo(function NextFloorList({
	nodes,
	floorMetaById,
	entityMatcher,
	entityUnderlines,
	stageMode,
	userAvatarUrl,
	userDisplayName,
	assistantName,
	assistantAvatarUrl,
	speakerAvatars,
	greetings,
	greetingBusy = false,
	onChooseGreeting,
	isMobile,
	focusedNodeId,
	inlineEditNodeId,
	replaceSession,
	storyId,
	active = true,
	headNodeId,
	headRevision,
	isStreaming = false,
	floorRendersById,
	sandboxPolicy,
	onOpenDagAtNode,
	onFocusNode,
	onEntityClick,
	onEntityHover,
	onEntityHoverLeave,
	onOpenVersions,
	onSwitchCandidate,
	onChooseOption,
	onSendMessage,
	onFillInput,
	onFloorsMutated,
	onRerollLast,
	onAddCandidate,
	onRetractLast,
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
	const [sheetNode, setSheetNode] = useState<StoryPathNode | null>(null);
	const [rerollMenuNodeId, setRerollMenuNodeId] = useState<string | null>(null);
	const [brokenAvatars, setBrokenAvatars] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clearLongPress = useCallback(() => {
		if (pressTimerRef.current !== null) {
			clearTimeout(pressTimerRef.current);
			pressTimerRef.current = null;
		}
	}, []);

	useEffect(() => clearLongPress, [clearLongPress]);
	useEffect(() => {
		if (isStreaming) setRerollMenuNodeId(null);
	}, [isStreaming]);

	const handleTouchStart =
		(node: StoryPathNode) => (_event: TouchEvent<HTMLElement>) => {
			if (!isMobile || inlineEditNodeId === node.id) return;
			clearLongPress();
			pressTimerRef.current = setTimeout(() => {
				pressTimerRef.current = null;
				setSheetNode(node);
			}, 450);
		};

	const handleBodyClick =
		(node: StoryPathNode) => (event: MouseEvent<HTMLDivElement>) => {
			onFocusNode(node.id);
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
		if (!isMobile) onStartInlineEdit(node);
	};

	const handleSelectionReplace = (node: StoryPathNode) => {
		const raw = node.raw;
		const sel = typeof window !== "undefined" ? window.getSelection() : null;
		const selectedText = sel?.toString().trim() ?? "";
		if (selectedText.length > 0) {
			const idx = raw.indexOf(selectedText);
			if (idx >= 0) {
				onStartReplace(
					node,
					snapToSentenceRange(raw, idx, idx + selectedText.length),
					false,
				);
				return;
			}
		}
		onStartReplace(
			node,
			snapToSentenceRange(raw, Math.max(0, raw.length - 12), raw.length),
			false,
		);
	};

	const markAvatarBroken = useCallback((url: string) => {
		setBrokenAvatars((prev) => {
			if (prev.has(url)) return prev;
			const next = new Set(prev);
			next.add(url);
			return next;
		});
	}, []);

	const renderFloorItem = (node: StoryPathNode, index: number) => {
		const isLast = index === nodes.length - 1;
		const siblingCount = node.candidateCount ?? 1;
		const siblingIdx = node.candidateIndex ?? 1;
		const meta = floorMetaById.get(node.id);
		const isEditing = inlineEditNodeId === node.id;
		const isReplacing = replaceSession?.nodeId === node.id;
		const isFloorZero = node.parentId === null;
		const locationHint = meta?.slate?.change ?? meta?.notes[0]?.title ?? null;

		const speakerName =
			node.role === "user"
				? userDisplayName?.trim() || "你"
				: assistantName?.trim() || "叙事";
		const rawAvatar =
			node.role === "user"
				? userAvatarUrl
				: (speakerAvatars?.get(speakerName) ?? assistantAvatarUrl ?? null);
		const avatarUrl =
			rawAvatar && !brokenAvatars.has(rawAvatar) ? rawAvatar : null;

		return (
			<article
				key={node.id}
				className="next-floor"
				data-role={node.role}
				data-opening-root={isFloorZero ? "true" : undefined}
				data-focused={focusedNodeId === node.id ? "true" : undefined}
				data-testid={`${NEXT_TESTIDS.floorItemPrefix}${node.id}`}
				onTouchStart={handleTouchStart(node)}
				onTouchEnd={clearLongPress}
				onTouchMove={clearLongPress}
				onTouchCancel={clearLongPress}
			>
				{stageMode === "theater" ? (
					<NextFloorTheaterHead
						nodeId={node.id}
						speakerName={speakerName}
						avatarUrl={avatarUrl}
						onAvatarError={markAvatarBroken}
					/>
				) : null}

				{isEditing ? (
					<InlineFloorEditor
						key={node.id}
						node={node}
						onSave={onSaveInlineEdit}
						onCancel={onCancelInlineEdit}
					/>
				) : (
					<div
						className="next-floor-body"
						onClick={handleBodyClick(node)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !isMobile) onFocusNode(node.id);
						}}
						onDoubleClick={handleBodyDoubleClick(node)}
					>
						<NextFloorRichContent
							node={node}
							floorIndex={index}
							totalFloors={nodes.length}
							storyId={storyId}
							headNodeId={headNodeId}
							headRevision={headRevision}
							entityMatcher={entityMatcher}
							entityUnderlines={entityUnderlines}
							floorRender={floorRendersById?.get(node.id)}
							sandboxPolicy={sandboxPolicy}
							onEntityClick={onEntityClick}
							onEntityHover={onEntityHover}
							onEntityHoverLeave={onEntityHoverLeave}
							onChooseOption={onChooseOption}
							onSendMessage={onSendMessage}
							onFillInput={onFillInput}
							onFloorsMutated={onFloorsMutated}
							onSandboxRejected={(rejection) => {
								// 楼层 iframe 的桥拒绝与联网拦截都要落盘，否则检视器里的
								// 「沙箱拒绝」永远是空的（`NextFloorRichContent` 的默认回调是空函数）。
								if (storyId === undefined) return;
								void api.recordSandboxRejection(storyId, {
									nodeId: rejection.nodeId,
									renderer: rejection.renderer,
									kind: rejection.kind,
									target: rejection.target,
									reason: rejection.reason,
								});
							}}
						/>
						{isFloorZero && greetings ? (
							<NextFloorGreetingSwitcher
								greetings={greetings}
								busy={greetingBusy}
								disabled={isStreaming}
								onChooseGreeting={onChooseGreeting}
							/>
						) : null}
						<NextFloorSwipeInline
							node={node}
							siblingIdx={siblingIdx}
							siblingCount={siblingCount}
							onSwitchCandidate={onSwitchCandidate}
							onOpenVersions={onOpenVersions}
						/>
					</div>
				)}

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
								data-testid={NEXT_TESTIDS.replaceInstructionInput}
								value={replaceSession.instruction}
								onChange={(e) => onUpdateReplaceInstruction(e.target.value)}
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

				{isLast &&
				!isEditing &&
				(node.role === "assistant" ||
					onRetractLast !== undefined ||
					onOpenDagAtNode !== undefined) ? (
					<div
						className="next-last-actions"
						data-testid={NEXT_TESTIDS.floorLastActionLine}
					>
						{node.role === "assistant" ? (
							<>
								<div style={{ position: "relative" }}>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={isFloorZero || isStreaming}
										aria-haspopup="menu"
										aria-expanded={rerollMenuNodeId === node.id}
										title={
											isFloorZero
												? "开场第 0 楼无法重新生成；请使用开场白切换器 ‹ 1/N ›"
												: undefined
										}
										data-testid={NEXT_TESTIDS.floorRerollBtn}
										onClick={() =>
											setRerollMenuNodeId((prev) =>
												prev === node.id ? null : node.id,
											)
										}
									>
										重写 ▾
									</button>
									<NextRerollReasonMenu
										open={
											!isFloorZero &&
											!isStreaming &&
											rerollMenuNodeId === node.id
										}
										active={active}
										onClose={() => setRerollMenuNodeId(null)}
										onSelectReason={(reason, customReason) =>
											onRerollLast(node, reason, customReason)
										}
									/>
								</div>

								<button
									type="button"
									className="next-btn next-btn-ghost"
									disabled={isFloorZero || isStreaming}
									title={
										isFloorZero
											? "开场第 0 楼无法新增候选；请使用开场白切换器 ‹ 1/N ›"
											: undefined
									}
									data-testid={NEXT_TESTIDS.floorAddCandidateBtn}
									onClick={() => onAddCandidate(node)}
								>
									新增版本
								</button>
							</>
						) : null}
						{!isStreaming &&
						(onRetractLast ||
							onOpenDagAtNode ||
							(!isMobile && node.role === "assistant")) ? (
							<ActionDisclosure label="更多操作" active={active}>
								{node.role === "assistant" && !isMobile ? (
									<>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											onClick={() => handleSelectionReplace(node)}
										>
											划选改写
										</button>
									</>
								) : null}
								{onRetractLast ? (
									<>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											data-testid={NEXT_TESTIDS.floorRetractBtn}
											onClick={() => onRetractLast(node)}
										>
											撤回本楼
										</button>
									</>
								) : null}
								{onOpenDagAtNode ? (
									<>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											data-testid={NEXT_TESTIDS.floorActionCompareBtn}
											onClick={() => onOpenDagAtNode(node, "compare")}
										>
											对比支线
										</button>

										<button
											type="button"
											className="next-btn next-btn-ghost"
											data-testid={NEXT_TESTIDS.floorActionReplayBtn}
											onClick={() => onOpenDagAtNode(node, "replay")}
										>
											从此楼重新提取
										</button>
									</>
								) : null}
							</ActionDisclosure>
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
	};

	return (
		<div data-testid={NEXT_TESTIDS.floorList}>
			{nodes.length > VIRTUAL_FLOOR_THRESHOLD ? (
				<NextFloorWindow
					nodes={nodes}
					active={active}
					renderFloor={renderFloorItem}
				/>
			) : (
				nodes.map((node, index) => renderFloorItem(node, index))
			)}
			<NextMobileFloorSheet
				node={sheetNode}
				active={active}
				onClose={() => setSheetNode(null)}
				onAction={onLongPressAction}
				onStartInlineEdit={onStartInlineEdit}
				onOpenDagAtNode={onOpenDagAtNode}
			/>
		</div>
	);
});
