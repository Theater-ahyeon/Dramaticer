import type { RerollReason } from "@dramaticer/core";
import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import type {
	DisplayedContent,
	FloorRenderView,
	ForkStoryResponse,
	ImageWorkflowsView,
	StoryCheckpointView,
	StoryFloorsView,
	StoryPath,
	StorySandboxView,
	TtsAttributedParagraph,
} from "@dramaticer/protocol";
import {
	type RefObject,
	Suspense,
	lazy,
	memo,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api, isCasConflictApiError } from "../api";
import type { FloorFrameRejection } from "../components/chat/FloorFrame";
import { FloorSwipeControl } from "../components/chat/FloorSwipeControl";
import {
	CardFrontendBanner,
	isVirtualSandboxDomain,
	partitionPublicAssetSuggestions,
} from "../sandbox/CardFrontendBanner";
import { FloorImageList } from "./FloorImages";
import {
	Prose,
	type ProseTtsProps,
	stripUnclosedStreamingMeta,
} from "./FloorProse";
import { Opening } from "./Opening";
import {
	type NodeCorrectMode,
	type ProseSelectionTarget,
	SelectionRewritePopover,
	applyRawRangeEdit,
	extractProseSelection,
	resolveUniqueSelectionRange,
} from "./SelectionRewritePopover";
import { collectSiblingIds } from "./branch-tree";
import {
	formatFriendlyModelError,
	shouldRenderOptimisticSaid,
} from "./model-errors";
import { extractCleanProse } from "./play-bookmarks";
import { MODE_STAGES, PAGE, WHY, reachedStage } from "./play-session-types";
import type { TtsPlaybackController, TtsPlaybackState } from "./tts-player";
import { TLink, errorText, isImeComposing, sp, useToast } from "./ui";
import type { PlaySession } from "./usePlaySession";

const FloorFrame = lazy(() =>
	import("../components/chat/FloorFrame").then((m) => ({
		default: m.FloorFrame,
	})),
);

/** 超过该楼层数时默认窗口化，仅挂载末尾最近楼层，顶部按需展开。 */
export const FLOOR_WINDOW_THRESHOLD = 35;
export const FLOOR_WINDOW_DEFAULT = 30;
export const FLOOR_WINDOW_STEP = 30;
/** 末尾视口内楼层不加 content-visibility: auto，避免首屏延迟评估。 */
const TAIL_EAGER_COUNT = 4;

const EMPTY_BLOCKS: readonly DisplayedContent[] = [];
const EMPTY_WORKFLOWS: ImageWorkflowsView["workflows"] = [];
const EMPTY_DOMAINS: readonly string[] = [];

type PathNode = StoryPath["nodes"][number];
type FloorMeta = StoryFloorsView["floors"][number];

export interface FixDraftState {
	readonly nodeId: string;
	readonly quote: string;
	readonly mode: NodeCorrectMode;
	readonly range?: { readonly start: number; readonly end: number };
	readonly persistWill: boolean;
}

/** 计算当前窗口化应挂载的楼层切片。 */
export function computeVisibleFloorWindow<T>(
	nodes: readonly T[],
	visibleCount: number,
): { readonly hiddenCount: number; readonly visibleNodes: readonly T[] } {
	if (nodes.length <= FLOOR_WINDOW_THRESHOLD || visibleCount >= nodes.length) {
		return { hiddenCount: 0, visibleNodes: nodes };
	}
	const keep = Math.max(FLOOR_WINDOW_DEFAULT, visibleCount);
	if (keep >= nodes.length) {
		return { hiddenCount: 0, visibleNodes: nodes };
	}
	const hiddenCount = nodes.length - keep;
	return { hiddenCount, visibleNodes: nodes.slice(hiddenCount) };
}

interface FloorRowActions {
	readonly switchBranch: (targetNodeId: string) => Promise<void>;
	readonly createSwipeCandidate: (
		nodeId: string,
		text: string,
	) => Promise<boolean>;
	readonly editNodeCandidate: (
		nodeId: string,
		text: string,
	) => Promise<boolean>;
	readonly retryNode: (nodeId: string) => void;
	readonly copyFloorText: (raw: string) => Promise<void>;
	readonly toggleMoreMenu: (nodeId: string) => void;
	readonly closeMoreMenu: () => void;
	readonly touchNode: (nodeId: string) => void;
	readonly branchHere: (nodeId: string, no: number | undefined) => void;
	readonly openBookmarks?: () => void;
	readonly setNotesOn: (on: boolean) => void;
	readonly setWhyOpen: (updater: (value: boolean) => boolean) => void;
	readonly toggleFloorBookmark: (
		nodeId: string,
		floorNo: number | null,
		raw: string,
	) => void;
	readonly captureSelectionBeforeClick: (
		nodeId: string,
		nodeRaw: string,
	) => void;
	readonly startFix: (nodeId: string) => void;
	readonly organizeImages: (nodeId: string) => void;
	readonly openContextFull: (nodeId: string) => void;
	readonly inspectProseSelection: (
		nodeId: string,
		raw: string,
		proseEl: HTMLElement,
	) => void;
	readonly sendChoice: (choice: string) => void;
	readonly reloadPath: () => void;
	readonly toggleTtsParagraph: (
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	) => void;
	readonly revealHidden: (nodeId: string) => void;
	readonly hideRevealed: (nodeId: string) => void;
	readonly toggleRawView: (nodeId: string) => void;
	readonly setText: (text: string) => void;
	readonly refresh: () => void;
	readonly onSandboxRejected: (rejection: FloorFrameRejection) => void;
	readonly toggleNotes: (nodeId: string) => void;
	readonly setUndoFor: (key: string | null) => void;
	readonly undo: (nodeId: string, rewrite: boolean) => void;
	readonly reroll: (reason: RerollReason | null, label: string) => void;
	readonly setFix: (next: FixDraftState | null) => void;
	readonly setFixText: (value: string) => void;
	readonly submitFix: () => void;
	readonly openCheckpointDialog: (
		nodeId: string,
		floorNo: number | undefined,
	) => void;
	readonly openForkDialog: (
		nodeId: string,
		floorNo: number | undefined,
	) => void;
}

export interface UserFloorRowProps {
	readonly storyId: string;
	readonly node: PathNode;
	readonly meta: FloorMeta | undefined;
	readonly siblingIds: readonly string[];
	readonly busy: boolean;
	readonly showGenerateReply: boolean;
	readonly menuOpen: boolean;
	readonly touched: boolean;
	readonly checkpoint?: StoryCheckpointView;
	readonly deferred: boolean;
	readonly actions: FloorRowActions;
}

/** 独立 memo 化的用户楼层：流式输出每 token 期间绝不触发历史用户楼重绘。 */
export const MemoUserFloorRow = memo(function UserFloorRow({
	storyId,
	node,
	meta,
	siblingIds,
	busy,
	showGenerateReply,
	menuOpen,
	touched,
	checkpoint,
	deferred,
	actions,
}: UserFloorRowProps) {
	const candidateCount = node.candidateCount ?? 1;
	const candidateIndex = node.candidateIndex ?? 1;
	const isDirectorCue = node.turnKind === "director_cue";
	const oocText = node.oocDirective?.trim() ?? "";
	const baseClass = isDirectorCue ? "said director-cue" : "said";
	const className = deferred ? `${baseClass} flr-deferred` : baseClass;

	return (
		<div
			className={className}
			id={`floor-${node.id}`}
			data-touched={touched ? "true" : undefined}
			data-menu-open={menuOpen ? "true" : undefined}
			onPointerDown={(event) => {
				if (event.pointerType === "touch") actions.touchNode(node.id);
			}}
		>
			<div className="said-bubble">
				{isDirectorCue ? (
					<details className="director-cue-badge">
						<summary>
							<span className="pill gold">OOC</span>
						</summary>
						<p>{oocText !== "" ? oocText : node.raw}</p>
					</details>
				) : (
					<>
						<p>{node.raw}</p>
						{oocText !== "" ? (
							<details className="ooc-note-pill">
								<summary className="pill mute">附带 OOC</summary>
								<p>{oocText}</p>
							</details>
						) : null}
					</>
				)}
			</div>
			<div
				className="said-acts"
				data-node-id={node.id}
				data-candidates={candidateCount > 1 ? "" : undefined}
				aria-label="这一句的操作"
			>
				<FloorSwipeControl
					nodeId={node.id}
					storyId={storyId}
					currentRaw={node.raw}
					candidateCount={candidateCount}
					candidateIndex={candidateIndex}
					siblingIds={siblingIds}
					busy={busy}
					onSelectCandidate={actions.switchBranch}
					onCreateCandidate={actions.createSwipeCandidate}
					onEditCandidate={actions.editNodeCandidate}
					renderTriggers={({ swipeNav, openCreate, openEdit }) => (
						<>
							{swipeNav}
							{checkpoint !== undefined ? (
								<button
									type="button"
									className="pill teal"
									title={`命名存档点：${checkpoint.label}`}
									onClick={() =>
										actions.openCheckpointDialog(node.id, meta?.no)
									}
								>
									存档点 · {checkpoint.label}
								</button>
							) : null}
							{showGenerateReply ? (
								<button
									type="button"
									className="btn sm"
									title="为这条发言生成回复"
									onClick={() => actions.retryNode(node.id)}
								>
									生成回复
								</button>
							) : null}
							<span className="flr-hover-tools">
								{openEdit === undefined ? null : (
									<button
										type="button"
										className="btn ghost sm"
										aria-label="整楼编辑"
										title="修改整楼内容并保存为新版本"
										disabled={busy}
										onClick={openEdit}
									>
										整楼编辑
									</button>
								)}
								<button
									type="button"
									className="btn ghost sm"
									aria-label="复制本楼内容"
									title="复制本楼正文"
									onClick={() => void actions.copyFloorText(node.raw)}
								>
									复制
								</button>
								<span className="flr-more-wrap">
									<button
										type="button"
										className="btn ghost sm flr-more-btn"
										aria-label="更多楼层操作"
										title="更多楼层操作"
										aria-haspopup="menu"
										aria-expanded={menuOpen}
										onClick={(event) => {
											event.stopPropagation();
											actions.toggleMoreMenu(node.id);
										}}
									>
										⋯
									</button>
									{menuOpen ? (
										<div
											className="flr-more-menu"
											role="menu"
											aria-label="更多操作"
										>
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title={
													checkpoint !== undefined
														? "重命名或移除当前楼层的存档点"
														: "将当前楼层设为命名存档点，便于在分支树中快速定位"
												}
												onClick={() => {
													actions.closeMoreMenu();
													actions.openCheckpointDialog(node.id, meta?.no);
												}}
											>
												{checkpoint !== undefined ? "管理存档点" : "设为存档点"}
											</button>
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title="从本楼复制主线历史与状态，创建独立的新故事"
												onClick={() => {
													actions.closeMoreMenu();
													actions.openForkDialog(node.id, meta?.no);
												}}
											>
												从这里分叉为新故事
											</button>
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title="在当前位置新增一个可选版本，保留原版本"
												onClick={() => {
													actions.closeMoreMenu();
													openCreate();
												}}
											>
												新增版本
											</button>
											{node.parentId !== null ? (
												<button
													type="button"
													role="menuitem"
													disabled={busy}
													title="回退到此楼层并从这里继续分支"
													onClick={() => {
														actions.closeMoreMenu();
														actions.branchHere(node.id, meta?.no);
													}}
												>
													停在此处
												</button>
											) : null}
										</div>
									) : null}
								</span>
							</span>
						</>
					)}
				/>
			</div>
		</div>
	);
});

export interface AssistantFloorRowProps {
	readonly storyId: string;
	readonly node: PathNode;
	readonly meta: FloorMeta | undefined;
	readonly parsedItems: readonly DisplayedContent[];
	readonly frame: FloorRenderView | undefined;
	readonly siblingIds: readonly string[];
	readonly busy: boolean;
	readonly isLastAssistant: boolean;
	readonly lastRef: RefObject<HTMLElement | null> | undefined;
	readonly statusOn: boolean;
	readonly visualStageEnabled: boolean;
	readonly workflows: ImageWorkflowsView["workflows"];
	readonly sandboxData: StorySandboxView | null;
	readonly headNodeId: string | null;
	readonly headRevision: number | undefined;
	readonly menuOpen: boolean;
	readonly touched: boolean;
	readonly isBookmarked: boolean;
	readonly checkpoint?: StoryCheckpointView;
	readonly isJumped: boolean;
	readonly isNotesOpen: boolean;
	readonly isHiddenRevealed: boolean;
	readonly isRawView: boolean;
	readonly isOrganizing: boolean;
	readonly imageHintText: string | null;
	readonly whyOpen: boolean;
	readonly activeUndoKey: string | null;
	readonly activeFix: FixDraftState | null;
	readonly fixText: string;
	readonly fixBusy: boolean;
	readonly ttsActive: boolean;
	readonly ttsActiveParagraph: number | null;
	readonly ttsStatus: TtsPlaybackState["status"] | null;
	readonly ttsSpeakers: ReadonlyMap<number, TtsAttributedParagraph> | undefined;
	readonly deferred: boolean;
	readonly actions: FloorRowActions;
}

/** 独立 memo 化的助手楼层：严格按单楼切片 props 比较，流式每 token 0 次触发历史楼层重绘。 */
export const MemoAssistantFloorRow = memo(function AssistantFloorRow({
	storyId,
	node,
	meta,
	parsedItems,
	frame,
	siblingIds,
	busy,
	isLastAssistant,
	lastRef,
	statusOn,
	visualStageEnabled,
	workflows,
	sandboxData,
	headNodeId,
	headRevision,
	menuOpen,
	touched,
	isBookmarked,
	checkpoint,
	isJumped,
	isNotesOpen,
	isHiddenRevealed,
	isRawView,
	isOrganizing,
	imageHintText,
	whyOpen,
	activeUndoKey,
	activeFix,
	fixText,
	fixBusy,
	ttsActive,
	ttsActiveParagraph,
	ttsStatus,
	ttsSpeakers,
	deferred,
	actions,
}: AssistantFloorRowProps) {
	const candidateCount = node.candidateCount ?? 1;
	const candidateIndex = node.candidateIndex ?? 1;
	const cleanProse = useMemo(() => extractCleanProse(node.raw), [node.raw]);
	const hasRawDiff = cleanProse !== node.raw.trim();

	const ttsProps = useMemo<ProseTtsProps | undefined>(() => {
		if (!ttsActive) return undefined;
		return {
			activeParagraph: ttsActiveParagraph,
			status: ttsStatus,
			speakers: ttsSpeakers,
			onToggleParagraph: (paragraphIndex, text, speaker) =>
				actions.toggleTtsParagraph(node.id, paragraphIndex, text, speaker),
		};
	}, [ttsActive, ttsActiveParagraph, ttsStatus, ttsSpeakers, actions, node.id]);

	return (
		<div
			className={deferred ? "flr-block flr-deferred" : "flr-block"}
			data-touched={touched ? "true" : undefined}
			data-menu-open={menuOpen ? "true" : undefined}
			onPointerDown={(event) => {
				if (event.pointerType === "touch") actions.touchNode(node.id);
			}}
		>
			{meta?.slate ? (
				<div className="slate">
					<i />
					<span>第 {meta.slate.scene} 场</span>
					{meta.slate.change ? <span>{meta.slate.change}</span> : null}
					<span className="who">
						在场：{meta.slate.present.join("、") || "—"}
					</span>
				</div>
			) : null}
			<article
				className={isJumped ? "flr is-jumped" : "flr"}
				id={`floor-${node.id}`}
				ref={isLastAssistant ? lastRef : undefined}
			>
				<div className="prose-col">
					<div
						className="flr-acts flr-head-bar"
						data-node-id={node.id}
						data-candidates={candidateCount > 1 ? "" : undefined}
						aria-label={`第 ${meta?.no ?? "?"} 楼的操作`}
					>
						<FloorSwipeControl
							nodeId={node.id}
							storyId={storyId}
							currentRaw={node.raw}
							candidateCount={candidateCount}
							candidateIndex={candidateIndex}
							siblingIds={siblingIds}
							busy={busy}
							onSelectCandidate={actions.switchBranch}
							onCreateCandidate={actions.createSwipeCandidate}
							onEditCandidate={actions.editNodeCandidate}
							renderTriggers={({ swipeNav, openCreate, openEdit }) => (
								<>
									<span className="flr-head-left">
										{meta !== undefined ? (
											<span className="flr-no-pill">第 {meta.no} 楼</span>
										) : null}
										{swipeNav}
										{isBookmarked ? (
											<button
												type="button"
												className="flr-bookmark-pill"
												aria-label="查看故事书签"
												title="查看已收藏书签"
												onClick={actions.openBookmarks}
											>
												★ 书签
											</button>
										) : null}
										{checkpoint !== undefined ? (
											<button
												type="button"
												className="pill teal"
												aria-label={`管理存档点 ${checkpoint.label}`}
												title={`命名存档点：${checkpoint.label}`}
												onClick={() =>
													actions.openCheckpointDialog(node.id, meta?.no)
												}
											>
												存档点 · {checkpoint.label}
											</button>
										) : null}
										{meta?.notes.some((n) => n.hintAction !== undefined) ? (
											<button
												type="button"
												className="flr-inline-alert"
												title="打开侧边记录查看一致性提醒"
												onClick={() => actions.setNotesOn(true)}
											>
												⚠ 检出一致性提醒
											</button>
										) : null}
									</span>
									<span className="flr-hover-tools">
										{isLastAssistant ? (
											<button
												type="button"
												className="btn ghost sm"
												aria-label="重写"
												title="重新生成本楼回复"
												disabled={busy}
												aria-expanded={whyOpen}
												onClick={() => actions.setWhyOpen((value) => !value)}
											>
												重写
											</button>
										) : null}
										{openEdit === undefined ? null : (
											<button
												type="button"
												className="btn ghost sm"
												aria-label="整楼编辑"
												title="修改整楼内容并保存为新版本"
												disabled={busy}
												onClick={openEdit}
											>
												整楼编辑
											</button>
										)}
										<button
											type="button"
											className="btn ghost sm"
											aria-label="复制本楼正文"
											title="复制本楼正文"
											onClick={() => void actions.copyFloorText(cleanProse)}
										>
											复制
										</button>
										<span className="flr-more-wrap">
											<button
												type="button"
												className="btn ghost sm flr-more-btn"
												aria-label="更多楼层操作"
												title="更多楼层操作"
												aria-haspopup="menu"
												aria-expanded={menuOpen}
												onClick={(event) => {
													event.stopPropagation();
													actions.toggleMoreMenu(node.id);
												}}
											>
												⋯
											</button>
											{menuOpen ? (
												<div
													className="flr-more-menu"
													role="menu"
													aria-label="更多楼层操作"
												>
													<button
														type="button"
														role="menuitem"
														disabled={busy}
														title={
															checkpoint !== undefined
																? "重命名或取消当前楼层的存档点"
																: "将当前楼层设为命名存档点，便于在分支树中快速定位"
														}
														onClick={() => {
															actions.closeMoreMenu();
															actions.openCheckpointDialog(node.id, meta?.no);
														}}
													>
														{checkpoint !== undefined
															? "管理存档点"
															: "设为存档点"}
													</button>
													<button
														type="button"
														role="menuitem"
														disabled={busy}
														title="从本楼复制主线历史与状态，创建独立的新故事"
														onClick={() => {
															actions.closeMoreMenu();
															actions.openForkDialog(node.id, meta?.no);
														}}
													>
														从这里分叉为新故事
													</button>
													<button
														type="button"
														role="menuitem"
														title={
															isBookmarked
																? "从故事书签移除本楼"
																: "将本楼加入故事书签"
														}
														onClick={() => {
															actions.closeMoreMenu();
															actions.toggleFloorBookmark(
																node.id,
																meta?.no ?? null,
																node.raw,
															);
														}}
													>
														{isBookmarked ? "取消书签" : "收藏书签"}
													</button>
													<button
														type="button"
														role="menuitem"
														title="在只读视图中查看本楼原始文本"
														onClick={() => {
															actions.closeMoreMenu();
															actions.toggleRawView(node.id);
														}}
													>
														{isRawView ? "返回正文" : "查看原文"}
													</button>
													{hasRawDiff ? (
														<button
															type="button"
															role="menuitem"
															title="复制包含原始标签的完整原文"
															onClick={() => {
																actions.closeMoreMenu();
																void actions.copyFloorText(node.raw);
															}}
														>
															复制原文
														</button>
													) : null}
													<button
														type="button"
														role="menuitem"
														disabled={busy}
														title="在当前楼层新增一个可选版本，保留原版本"
														onClick={() => {
															actions.closeMoreMenu();
															openCreate();
														}}
													>
														新增版本
													</button>
													<button
														type="button"
														role="menuitem"
														disabled={busy}
														title="先在正文中划选文字，再按要求局部改写"
														onMouseDown={() =>
															actions.captureSelectionBeforeClick(
																node.id,
																node.raw,
															)
														}
														onClick={() => {
															actions.closeMoreMenu();
															actions.startFix(node.id);
														}}
													>
														划选改写
													</button>
													{isLastAssistant ? null : (
														<button
															type="button"
															role="menuitem"
															disabled={busy}
															title="从本楼开启新分支，原后续保留在分支树中"
															onClick={() => {
																actions.closeMoreMenu();
																actions.branchHere(node.id, meta?.no);
															}}
														>
															从这里分支
														</button>
													)}
													{visualStageEnabled ? (
														<button
															type="button"
															role="menuitem"
															disabled={busy || isOrganizing}
															title="为当前楼层生成场景插图"
															onClick={() => {
																actions.closeMoreMenu();
																actions.organizeImages(node.id);
															}}
														>
															{isOrganizing ? "整理中…" : "画这一幕"}
														</button>
													) : null}
													<button
														type="button"
														role="menuitem"
														disabled={busy}
														title="查看这一楼发送给模型的完整上下文"
														onClick={() => {
															actions.closeMoreMenu();
															actions.openContextFull(node.id);
														}}
													>
														上下文
													</button>
												</div>
											) : null}
										</span>
									</span>
								</>
							)}
						/>
					</div>
					{isRawView ? (
						<div className="flr-raw-view" aria-label="楼层原文只读视图">
							<div className="flr-raw-head">
								<span className="muted">原文视图（只读，不修改原文）</span>
								<div className="flr-raw-acts">
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => void actions.copyFloorText(node.raw)}
									>
										复制原文
									</button>
									<button
										type="button"
										className="btn sm"
										onClick={() => actions.toggleRawView(node.id)}
									>
										返回正文
									</button>
								</div>
							</div>
							<pre className="flr-raw-pre">{node.raw}</pre>
						</div>
					) : (
						<div
							className="prose"
							data-node-id={node.id}
							onMouseUp={(event) =>
								actions.inspectProseSelection(
									node.id,
									node.raw,
									event.currentTarget,
								)
							}
							onKeyUp={(event) =>
								actions.inspectProseSelection(
									node.id,
									node.raw,
									event.currentTarget,
								)
							}
						>
							{frame === undefined ? (
								<>
									<Prose
										items={parsedItems}
										onChooseOption={actions.sendChoice}
										nodeId={node.id}
										hideStatus={!statusOn}
										images={node.images}
										workflows={workflows}
										onImagesChanged={actions.reloadPath}
										tts={ttsProps}
									/>
									{meta?.no === 1 && parsedItems.length === 0 ? (
										<p className="flr-empty">
											这一楼没有可显示的正文：开场白是空白或只含卡片脚本。直接输入行动就能开始。
										</p>
									) : null}
								</>
							) : frame.isHidden && !isHiddenRevealed ? (
								<div className="flr-hidden">
									<span>该楼层已被卡片脚本设为隐藏（原文未修改）</span>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => actions.revealHidden(node.id)}
									>
										显示原文
									</button>
								</div>
							) : (
								<>
									{frame.isHidden ? (
										<div className="flr-hidden">
											<span>当前为隐藏楼层的展开视图</span>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => actions.hideRevealed(node.id)}
											>
												收起
											</button>
										</div>
									) : null}
									<Suspense fallback={null}>
										<FloorFrame
											storyId={storyId}
											render={frame}
											allowedDomainGroups={sandboxData?.allowedDomainGroups}
											allowedDomains={
												sandboxData?.allowedDomains ?? EMPTY_DOMAINS
											}
											allowDynamicEval={sandboxData?.allowDynamicEval === true}
											grantedCapabilities={sandboxData?.grantedCapabilities}
											headNodeId={headNodeId}
											headRevision={headRevision}
											onSendMessage={actions.sendChoice}
											onFillInput={actions.setText}
											onFloorsMutated={actions.refresh}
											onRejected={actions.onSandboxRejected}
										/>
									</Suspense>
									{node.images.length > 0 ? (
										<FloorImageList
											images={node.images}
											workflows={workflows}
											onChanged={actions.reloadPath}
										/>
									) : null}
								</>
							)}
						</div>
					)}
				</div>
				<aside className={isNotesOpen ? "notes open" : "notes"}>
					<span className="fno">第 {meta?.no ?? "?"} 楼</span>
					{(meta?.notes ?? []).length > 0 ? (
						<button
							type="button"
							className="nmark"
							aria-expanded={isNotesOpen}
							title="展开或收起本楼侧边记录"
							onClick={() => actions.toggleNotes(node.id)}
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
									{activeUndoKey === `${node.id}:${index}` ? (
										<span className="undo-choice">
											<button
												type="button"
												disabled={busy}
												onClick={() => actions.undo(node.id, false)}
											>
												仅撤回
											</button>
											{isLastAssistant ? (
												<button
													type="button"
													disabled={busy}
													onClick={() => actions.undo(node.id, true)}
												>
													撤回并重写
												</button>
											) : null}
											<button
												type="button"
												disabled={busy}
												onClick={() => actions.setUndoFor(null)}
											>
												取消
											</button>
										</span>
									) : (
										<button
											type="button"
											disabled={busy}
											onClick={() => actions.setUndoFor(`${node.id}:${index}`)}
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
											onClick={() => actions.startFix(node.id)}
										>
											局部改写
										</button>
										{isLastAssistant ? (
											<button
												type="button"
												disabled={busy}
												onClick={() =>
													actions.reroll(
														note.hintAction?.kind === "suspectedOoc"
															? "off-character"
															: "ignored-instruction",
														note.hintAction?.reason ?? "修改本楼问题",
													)
												}
											>
												按此原因重写
											</button>
										) : null}
									</span>
								</>
							)}
						</div>
					))}
				</aside>
			</article>
			{imageHintText !== null ? (
				<output className="image-hint">
					{imageHintText}{" "}
					<TLink to={`/stories/${encodeURIComponent(storyId)}/prefs?tab=feat`}>
						去故事设置
					</TLink>
				</output>
			) : null}
			{isLastAssistant && whyOpen ? (
				<div className="why">
					<span>重写原因（可选）</span>
					<button
						type="button"
						className="chip"
						disabled={busy}
						onClick={() => actions.reroll(null, "")}
					>
						直接重写
					</button>
					{WHY.map((item) => (
						<button
							type="button"
							className="chip"
							key={item.reason}
							disabled={busy}
							onClick={() => actions.reroll(item.reason, item.label)}
						>
							{item.label}
						</button>
					))}
				</div>
			) : null}
			{activeFix !== null ? (
				<form
					className="fixbox"
					aria-label={
						activeFix.mode === "truncate_continue"
							? "从此处截断续写"
							: "划选改写"
					}
					onSubmit={(event) => {
						event.preventDefault();
						actions.submitFix();
					}}
				>
					<label>
						<span>
							{activeFix.mode === "truncate_continue"
								? "截断锚点（将保留此处之前并从头续写之后）"
								: "要改写的原文（可先划选正文自动填入）"}
						</span>
						<textarea
							rows={2}
							value={activeFix.quote}
							placeholder="请先在正文中划选文字，或在此粘贴原句"
							onChange={(event) => {
								const nextQuote = event.target.value;
								const nextRange = resolveUniqueSelectionRange(
									node.raw,
									nextQuote,
								);
								const { range: _prevRange, ...rest } = activeFix;
								actions.setFix({
									...rest,
									quote: nextQuote,
									...(nextRange === undefined ? {} : { range: nextRange }),
								});
							}}
						/>
					</label>
					<label>
						<span>
							{activeFix.mode === "truncate_continue"
								? "续写要求（可选）"
								: "改成什么样"}
						</span>
						<textarea
							rows={2}
							value={fixText}
							placeholder={
								activeFix.mode === "truncate_continue"
									? "从此处往后怎么展开（留空则按当前剧情自然续写）"
									: "改成…"
							}
							onChange={(event) => actions.setFixText(event.target.value)}
						/>
					</label>
					<label
						style={{
							display: "flex",
							alignItems: "center",
							gap: 6,
							fontSize: "0.85rem",
						}}
					>
						<input
							type="checkbox"
							checked={activeFix.persistWill}
							onChange={(event) =>
								actions.setFix({
									...activeFix,
									persistWill: event.target.checked,
								})
							}
						/>
						<span>将这次改写要求设为持久偏好</span>
					</label>
					<div className="fixbox-acts">
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => actions.setFix(null)}
							disabled={fixBusy}
						>
							取消
						</button>
						<button
							type="submit"
							className="btn gold sm"
							disabled={
								fixBusy ||
								activeFix.quote.trim() === "" ||
								(activeFix.mode === "replace" && fixText.trim() === "")
							}
						>
							{fixBusy
								? "改写中…"
								: activeFix.mode === "truncate_continue"
									? "截断并续写"
									: "只改这一段"}
						</button>
					</div>
				</form>
			) : null}
		</div>
	);
});

/** 独立流式楼层兄弟组件：把秒表计数与逐 token 渲染局限在末尾，不触发任何历史楼层重绘。 */
function StreamingFloorSection({
	nodes,
	streaming,
	statusOn,
	lastRef,
	onDismiss,
}: {
	readonly nodes: readonly PathNode[];
	readonly streaming: NonNullable<PlaySession["streaming"]>;
	readonly statusOn: boolean;
	readonly lastRef: RefObject<HTMLElement | null>;
	readonly onDismiss: () => void;
}) {
	const [elapsedSec, setElapsedSec] = useState(0);
	const startedAt = streaming.startedAt;
	const hasError = streaming.error !== null;

	useEffect(() => {
		if (hasError || startedAt === undefined) {
			setElapsedSec(0);
			return;
		}
		const tick = () =>
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		tick();
		const id = window.setInterval(tick, 1000);
		return () => window.clearInterval(id);
	}, [startedAt, hasError]);

	const stageNames = MODE_STAGES[streaming.mode];
	const stageReached = reachedStage(
		streaming.mode,
		streaming.stages,
		streaming.text !== "" || streaming.blocks !== null,
	);
	const currentStageStep = streaming.stages.at(-1) ?? null;

	return (
		<>
			{streaming.pushLabel === null ? null : (
				<div className="pushmark">▸ {streaming.pushLabel}</div>
			)}
			{shouldRenderOptimisticSaid(nodes, streaming) ? (
				<div className="said">
					<div className="said-bubble">
						<p>{streaming.said}</p>
					</div>
				</div>
			) : null}
			<article className="flr" ref={lastRef}>
				<div className="prose-col">
					<div className="flr-head-bar">
						<span className="flr-no-pill">
							{streaming.error ? "生成中断" : "正在写"}
						</span>
					</div>
					<div className="prose">
						{stageNames.length > 0 ? (
							<div className="stages">
								{stageNames.map((name, index) => (
									<span
										key={name}
										className={index <= stageReached ? "on" : undefined}
									>
										{name}
									</span>
								))}
								{!hasError &&
								(currentStageStep !== null || startedAt !== undefined) ? (
									<span
										className="stages-meta num"
										data-testid="streaming-stage-meta"
									>
										{currentStageStep !== null
											? `当前：${currentStageStep}`
											: null}
										{currentStageStep !== null && startedAt !== undefined
											? " · "
											: null}
										{startedAt !== undefined ? `已用 ${elapsedSec} 秒` : null}
									</span>
								) : null}
							</div>
						) : null}
						{streaming.checks.length > 0 ? (
							<div className="checks">
								{streaming.checks.map((check) => (
									<span key={check}>{check}</span>
								))}
							</div>
						) : null}
						{streaming.thinking && streaming.thinking.trim() !== "" ? (
							<details className="stream-thinking" data-non-prose="true">
								<summary>
									{streaming.text.trim() === "" &&
									streaming.blocks === null &&
									streaming.error === null
										? `正在构思（已用 ${elapsedSec} 秒 · 已思考 ${streaming.thinking.length} 字）`
										: `查看本轮思考（${streaming.thinking.length} 字）`}
								</summary>
								<p>{streaming.thinking}</p>
							</details>
						) : null}
						{streaming.blocks !== null ? (
							<Prose
								items={streaming.blocks}
								nodeId={null}
								hideStatus={!statusOn}
							/>
						) : streaming.text.trim() === "" && streaming.error === null ? (
							<p className="muted caret">
								{elapsedSec >= 3
									? `正在构思中（已等待 ${elapsedSec} 秒）…`
									: "正在构思…"}
							</p>
						) : (
							<div className="stream-prose-wrap">
								<Prose
									items={[
										{
											kind: "text",
											text: stripUnclosedStreamingMeta(streaming.text),
										},
									]}
									nodeId={null}
									hideStatus={!statusOn}
								/>
								{streaming.error === null ? (
									<span className="caret" aria-hidden="true" />
								) : null}
							</div>
						)}
						{streaming.error === null
							? null
							: (() => {
									const friendly = formatFriendlyModelError(streaming.error);
									const showConfigLink =
										streaming.noChannel === true || friendly.needsModelConfig;
									return (
										<div className="v4err err-card" role="alert">
											<div className="err-card-head">
												<span>{friendly.summary}</span>
												<div className="err-card-acts">
													{showConfigLink ? (
														<TLink className="btn gold sm" to="/settings">
															前往配置模型 →
														</TLink>
													) : null}
													{streaming.retry !== undefined ? (
														<button
															type="button"
															className={
																showConfigLink ? "btn sm" : "btn gold sm"
															}
															onClick={streaming.retry}
														>
															重试上一轮
														</button>
													) : null}
													<button
														type="button"
														className="btn ghost sm"
														onClick={onDismiss}
													>
														知道了
													</button>
												</div>
											</div>
											{friendly.detail !== null ? (
												<details className="err-detail">
													<summary>查看原始错误</summary>
													<code>{friendly.detail}</code>
												</details>
											) : null}
										</div>
									);
								})()}
					</div>
				</div>
				<aside className="notes">
					<span className="fno">正在写</span>
				</aside>
			</article>
		</>
	);
}

export function PlayFloorList({
	storyId,
	session,
	onOpenSessionZero,
	onSkipSessionZero,
	showSessionZeroSkip = false,
	onOpenBookmarks,
	checkpoints,
	onUpsertCheckpoint,
	onDeleteCheckpoint,
	onForkStory,
	onOpenStory,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly onOpenSessionZero?: () => void;
	readonly onSkipSessionZero?: () => void;
	readonly showSessionZeroSkip?: boolean;
	readonly onOpenBookmarks?: () => void;
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly onUpsertCheckpoint?: (
		nodeId: string,
		label: string,
	) => Promise<boolean>;
	readonly onDeleteCheckpoint?: (nodeId: string) => Promise<boolean>;
	readonly onForkStory?: (
		nodeId: string,
		title?: string,
	) => Promise<ForkStoryResponse | null>;
	readonly onOpenStory?: (storyId: string) => void;
}) {
	const toast = useToast();
	const [sandboxDismissed, setSandboxDismissed] = useState(false);
	const [localCheckpoints, setLocalCheckpoints] = useState<
		Readonly<Record<string, StoryCheckpointView>>
	>({});
	const effectiveCheckpoints = checkpoints ?? localCheckpoints;
	const [checkpointDraft, setCheckpointDraft] = useState<{
		readonly nodeId: string;
		readonly floorNo: number | undefined;
		readonly label: string;
		readonly existing: boolean;
		readonly busy: boolean;
		readonly error: string | null;
	} | null>(null);
	const [forkDraft, setForkDraft] = useState<{
		readonly nodeId: string;
		readonly floorNo: number | undefined;
		readonly title: string;
		readonly busy: boolean;
		readonly error: string | null;
		readonly result: ForkStoryResponse | null;
	} | null>(null);
	const [fix, setFix] = useState<FixDraftState | null>(null);
	const [selectionPop, setSelectionPop] = useState<ProseSelectionTarget | null>(
		null,
	);
	const [fixText, setFixText] = useState("");
	const [fixBusy, setFixBusy] = useState(false);
	const [undoFor, setUndoFor] = useState<string | null>(null);
	const [revealedHidden, setRevealedHidden] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [rawViewNodeIds, setRawViewNodeIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [moreActsNodeId, setMoreActsNodeId] = useState<string | null>(null);
	const [touchedNodeId, setTouchedNodeId] = useState<string | null>(null);
	const [visibleWindowCount, setVisibleWindowCount] =
		useState(FLOOR_WINDOW_DEFAULT);
	const expandScrollHeightRef = useRef<number | null>(null);
	const pendingRevealNodeIdRef = useRef<string | null>(null);
	const blockedKey = session.unallowedBlocked.join(",");
	// 新增未放行域名时自动重新展示拦截提示条，避免「忽略」后永久静默。
	useEffect(() => {
		if (blockedKey !== "") setSandboxDismissed(false);
	}, [blockedKey]);
	const capturedSelRef = useRef<{
		readonly nodeId: string;
		readonly quote: string;
		readonly range?: { readonly start: number; readonly end: number };
	} | null>(null);
	const [selectedSandboxPerms, setSelectedSandboxPerms] = useState<
		Readonly<Record<string, Partial<Record<SandboxDomainGroup, boolean>>>>
	>({});
	const [applyingSandboxPerms, setApplyingSandboxPerms] = useState(false);
	const [ttsPlayback, setTtsPlayback] = useState<TtsPlaybackState | null>(null);
	const [ttsAttributions, setTtsAttributions] = useState<
		ReadonlyMap<string, ReadonlyMap<number, TtsAttributedParagraph>>
	>(() => new Map());
	const ttsControllerRef = useRef<TtsPlaybackController | null>(null);
	const ttsSettingsRef = useRef(session.ttsSettings);
	ttsSettingsRef.current = session.ttsSettings;
	const ttsFetchedRef = useRef<Set<string>>(new Set());

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部沙箱、窗口与朗读状态
	useEffect(() => {
		setSandboxDismissed(false);
		setFix(null);
		setSelectionPop(null);
		setUndoFor(null);
		setRevealedHidden(new Set());
		setRawViewNodeIds(new Set());
		setMoreActsNodeId(null);
		setTouchedNodeId(null);
		setCheckpointDraft(null);
		setForkDraft(null);
		setLocalCheckpoints({});
		setVisibleWindowCount(FLOOR_WINDOW_DEFAULT);
		setSelectedSandboxPerms({});
		ttsControllerRef.current?.stop();
		setTtsPlayback(null);
		setTtsAttributions(new Map());
		ttsFetchedRef.current.clear();
	}, [storyId]);

	useEffect(() => {
		if (!session.ttsActive) {
			ttsControllerRef.current?.stop();
			ttsControllerRef.current = null;
			setTtsPlayback(null);
			return;
		}
		let cancelled = false;
		void import("./tts-player").then(({ createTtsPlaybackController }) => {
			if (cancelled) return;
			ttsControllerRef.current = createTtsPlaybackController({
				storyId,
				getSettings: () => ttsSettingsRef.current,
				onStateChange: setTtsPlayback,
				onError: (msg) => toast(msg),
			});
		});
		return () => {
			cancelled = true;
			ttsControllerRef.current?.stop();
			ttsControllerRef.current = null;
		};
	}, [session.ttsActive, storyId, toast]);

	useEffect(() => {
		if (!session.ttsActive) return;
		const assistantNodes = session.nodes.filter(
			(item) =>
				item.role === "assistant" && !ttsFetchedRef.current.has(item.id),
		);
		if (assistantNodes.length === 0) return;
		let active = true;
		for (const node of assistantNodes) {
			ttsFetchedRef.current.add(node.id);
			void api
				.attributeStoryTts(storyId, { nodeId: node.id })
				.then((result) => {
					if (!active) return;
					const byPara = new Map<number, TtsAttributedParagraph>();
					for (const p of result.paragraphs) {
						byPara.set(p.paragraphIndex, p);
					}
					setTtsAttributions((prev) => {
						const next = new Map(prev);
						next.set(node.id, byPara);
						return next;
					});
				})
				.catch(() => {
					ttsFetchedRef.current.delete(node.id);
				});
		}
		return () => {
			active = false;
		};
	}, [session.ttsActive, session.nodes, storyId]);

	useEffect(() => {
		if (selectionPop === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setSelectionPop(null);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".sel-rewrite-pop") !== null
			) {
				return;
			}
			setSelectionPop(null);
		};
		const onScroll = (event: Event) => {
			if (
				event.target instanceof Element &&
				event.target.closest(".sel-rewrite-pop") !== null
			) {
				return;
			}
			setSelectionPop(null);
		};
		const onResize = () => setSelectionPop(null);
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("scroll", onScroll, {
			passive: true,
			capture: true,
		});
		window.addEventListener("resize", onResize, { passive: true });
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onResize);
		};
	}, [selectionPop]);

	useEffect(() => {
		if (moreActsNodeId === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setMoreActsNodeId(null);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".flr-acts, .said-acts") !== null
			) {
				return;
			}
			setMoreActsNodeId(null);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [moreActsNodeId]);

	useEffect(() => {
		if (fix === null && !session.whyOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			if (fix !== null && !fixBusy) {
				setFix(null);
			} else if (session.whyOpen) {
				session.setWhyOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [fix, fixBusy, session.whyOpen, session.setWhyOpen]);

	useEffect(() => {
		if (touchedNodeId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(`[data-touched="true"]`) !== null
			) {
				return;
			}
			setTouchedNodeId(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [touchedNodeId]);

	const {
		path,
		nodes,
		metaById,
		lastId,
		parsed,
		sandbox,
		rendered,
		imageWorkflows,
		statusOn,
		tree,
		streaming,
		setStreaming,
		busy,
		dockTick,
		openNotes,
		organizing,
		imageHint,
		lastRef,
		whyOpen,
		unallowedBlocked,
		allowingDomain,
	} = session;

	const { hiddenCount, visibleNodes } = useMemo(
		() => computeVisibleFloorWindow(nodes, visibleWindowCount),
		[nodes, visibleWindowCount],
	);

	// 当 loadOlder（不论由顶部按钮还是检索条触发）向前拼接更早楼层时，同步扩展窗口，避免刚拉回的楼层仍被窗口隐藏。
	const prevNodeWindowRef = useRef<{
		readonly storyId: string;
		readonly firstId: string | null;
		readonly count: number;
	}>({ storyId, firstId: nodes[0]?.id ?? null, count: nodes.length });
	useEffect(() => {
		const prev = prevNodeWindowRef.current;
		const firstId = nodes[0]?.id ?? null;
		prevNodeWindowRef.current = { storyId, firstId, count: nodes.length };
		if (prev.storyId !== storyId) return;
		const added = nodes.length - prev.count;
		if (added > 0 && prev.firstId !== null && firstId !== prev.firstId) {
			setVisibleWindowCount((count) =>
				count >= nodes.length ? count : Math.max(count + added, nodes.length),
			);
		}
	}, [storyId, nodes]);

	// 搜楼/书签/外链跳到窗口外更早楼层时自动展开窗口并滚入视口。
	useEffect(() => {
		if (hiddenCount <= 0) return;
		const urlNodeId =
			typeof window === "undefined"
				? null
				: new URLSearchParams(window.location.search).get("node");
		const targetId = session.jumpedNodeId ?? urlNodeId;
		if (targetId === null || targetId === "") return;
		const idx = nodes.findIndex((item) => item.id === targetId);
		if (idx >= 0 && idx < hiddenCount) {
			pendingRevealNodeIdRef.current = targetId;
			setVisibleWindowCount(nodes.length - idx + 2);
		}
	}, [hiddenCount, nodes, session.jumpedNodeId]);

	// 展开窗口后保持滚动锚点，若由跳转触发则滚到目标楼层。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在窗口展开后校正滚动位置
	useLayoutEffect(() => {
		const targetId = pendingRevealNodeIdRef.current;
		if (targetId !== null) {
			pendingRevealNodeIdRef.current = null;
			document
				.getElementById(`floor-${targetId}`)
				?.scrollIntoView({ block: "center" });
			return;
		}
		const prevHeight = expandScrollHeightRef.current;
		if (prevHeight === null) return;
		expandScrollHeightRef.current = null;
		const delta = document.documentElement.scrollHeight - prevHeight;
		if (delta > 0) window.scrollBy(0, delta);
	}, [visibleWindowCount]);

	const siblingIdsByParent = useMemo(() => {
		const map = new Map<string | null, readonly string[]>();
		for (const node of nodes) {
			if (!map.has(node.parentId)) {
				map.set(node.parentId, collectSiblingIds(tree.data, node.parentId));
			}
		}
		return map;
	}, [nodes, tree.data]);

	const bookmarkIdSet = useMemo(
		() => new Set(session.bookmarks.map((item) => item.nodeId)),
		[session.bookmarks],
	);

	const workflows = useMemo(
		() => imageWorkflows.data?.workflows ?? EMPTY_WORKFLOWS,
		[imageWorkflows.data],
	);

	const copyFloorText = async (raw: string) => {
		try {
			await navigator.clipboard.writeText(raw);
			toast("已复制本楼正文");
		} catch {
			toast("浏览器不允许自动复制，请手动选中文本复制");
		}
	};

	const captureSelectionBeforeClick = (nodeId: string, nodeRaw: string) => {
		const proseEl = document.querySelector(
			`#floor-${CSS.escape(nodeId)} .prose`,
		);
		if (!(proseEl instanceof HTMLElement)) {
			capturedSelRef.current = null;
			return;
		}
		const extracted = extractProseSelection(
			proseEl,
			nodeRaw,
			window.getSelection(),
		);
		if (extracted !== null && !("error" in extracted)) {
			capturedSelRef.current = {
				nodeId,
				quote: extracted.quote,
				...(extracted.range === undefined ? {} : { range: extracted.range }),
			};
		} else {
			capturedSelRef.current = null;
		}
	};

	const startFix = (
		nodeId: string,
		override?: {
			readonly quote?: string;
			readonly mode?: NodeCorrectMode;
			readonly range?: { readonly start: number; readonly end: number };
		},
	) => {
		const nodeRaw = session.nodes.find((item) => item.id === nodeId)?.raw ?? "";
		let selected = override?.quote ?? "";
		let range = override?.range;
		if (override === undefined) {
			if (capturedSelRef.current?.nodeId === nodeId) {
				selected = capturedSelRef.current.quote;
				range = capturedSelRef.current.range;
				capturedSelRef.current = null;
			} else {
				const proseEl = document.querySelector(
					`#floor-${CSS.escape(nodeId)} .prose`,
				);
				if (proseEl instanceof HTMLElement) {
					const extracted = extractProseSelection(
						proseEl,
						nodeRaw,
						window.getSelection(),
					);
					if (extracted !== null && !("error" in extracted)) {
						selected = extracted.quote;
						range = extracted.range;
					}
				}
			}
		} else if (range === undefined && selected.trim() !== "") {
			range = resolveUniqueSelectionRange(nodeRaw, selected);
		}
		setSelectionPop(null);
		setFix({
			nodeId,
			quote: selected,
			mode: override?.mode ?? "replace",
			...(range === undefined ? {} : { range }),
			persistWill: false,
		});
		setFixText("");
	};

	const inspectProseSelection = (
		nodeId: string,
		raw: string,
		proseEl: HTMLElement,
	) => {
		if (session.busy) return;
		const extracted = extractProseSelection(
			proseEl,
			raw,
			window.getSelection(),
		);
		if (extracted === null || "error" in extracted) {
			// 被动框选用于复制时，不弹出报错打扰玩家。
			setSelectionPop(null);
			return;
		}
		setSelectionPop({
			nodeId,
			...extracted,
		});
	};

	/** 0-LLM 即时微编辑（删除选中 / 就地修改）：走 editNodeCandidate 新建 I4 兄弟节点，绝不修改原楼原文。 */
	const applySelectionDirectEdit = async (
		target: ProseSelectionTarget,
		replacement: string,
	): Promise<boolean> => {
		if (target.range === undefined) {
			toast("请精确在单段正文内划选后再编辑");
			return false;
		}
		const node = session.nodes.find((item) => item.id === target.nodeId);
		if (node === undefined) return false;
		const result = applyRawRangeEdit(node.raw, target.range, replacement);
		if ("error" in result) {
			toast(result.error);
			return false;
		}
		const ok = await session.editNodeCandidate(node.id, result.nextRaw);
		if (ok) {
			setSelectionPop(null);
			window.getSelection()?.removeAllRanges();
		}
		return ok;
	};

	const submitFix = async () => {
		if (fix === null) return;
		setFixBusy(true);
		try {
			await api.correctNode(fix.nodeId, {
				quote: fix.quote.trim(),
				instruction:
					fixText.trim() ||
					(fix.mode === "truncate_continue" ? "从此处继续重写后续发展" : ""),
				mode: fix.mode,
				...(fix.range === undefined ? {} : { range: fix.range }),
				...(fix.persistWill ? { persistWill: true } : {}),
				...session.casGuard(),
			});
			setFix(null);
			toast(fix.mode === "truncate_continue" ? "已从选段续写" : "已改写");
			session.refresh();
		} catch (error) {
			if (isCasConflictApiError(error)) {
				setFix(null);
				toast("分支版本已变化，已自动刷新最新分支");
				session.refresh();
				return;
			}
			toast(errorText(error));
		} finally {
			setFixBusy(false);
		}
	};

	const undo = async (nodeId: string, rewrite: boolean) => {
		setUndoFor(null);
		try {
			await api.call("POST", sp(storyId, "/director/undo"), { nodeId });
			if (rewrite && nodeId === session.lastAssistant?.id) {
				session.reroll("avoid-line", "别推这条线");
			} else {
				toast("已撤回");
				session.refresh();
			}
		} catch (error) {
			toast(errorText(error));
		}
	};

	const reroll = (reason: RerollReason | null, label: string) => {
		session.reroll(reason, label);
	};

	const toggleRawView = (nodeId: string) => {
		setRawViewNodeIds((previous) => {
			const next = new Set(previous);
			if (next.has(nodeId)) next.delete(nodeId);
			else next.add(nodeId);
			return next;
		});
	};

	useEffect(() => {
		if (checkpointDraft === null && forkDraft === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			if (checkpointDraft !== null && !checkpointDraft.busy) {
				setCheckpointDraft(null);
			} else if (forkDraft !== null && !forkDraft.busy) {
				setForkDraft(null);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [checkpointDraft, forkDraft]);

	const openCheckpointDialog = (
		nodeId: string,
		floorNo: number | undefined,
	) => {
		const existing = effectiveCheckpoints[nodeId];
		setCheckpointDraft({
			nodeId,
			floorNo,
			label:
				existing?.label ??
				(floorNo !== undefined ? `第 ${floorNo} 楼存档` : "重要节点"),
			existing: existing !== undefined,
			busy: false,
			error: null,
		});
	};

	const openForkDialog = (nodeId: string, floorNo: number | undefined) => {
		const baseTitle = session.title.trim() || "当前故事";
		const defaultTitle =
			floorNo !== undefined
				? `${baseTitle}（第 ${floorNo} 楼分支）`
				: `${baseTitle}（分支）`;
		setForkDraft({
			nodeId,
			floorNo,
			title: defaultTitle,
			busy: false,
			error: null,
			result: null,
		});
	};

	const submitCheckpoint = async () => {
		if (checkpointDraft === null) return;
		const trimmed = checkpointDraft.label.trim();
		if (trimmed.length === 0) {
			setCheckpointDraft((prev) =>
				prev === null ? null : { ...prev, error: "存档点名称不能为空" },
			);
			return;
		}
		setCheckpointDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			if (onUpsertCheckpoint !== undefined) {
				const ok = await onUpsertCheckpoint(checkpointDraft.nodeId, trimmed);
				if (ok) setCheckpointDraft(null);
				else {
					setCheckpointDraft((prev) =>
						prev === null ? null : { ...prev, busy: false },
					);
				}
				return;
			}
			const res = await api.upsertStoryCheckpoint(storyId, {
				nodeId: checkpointDraft.nodeId,
				label: trimmed,
			});
			setLocalCheckpoints(res.checkpoints);
			toast(`已保存存档点「${res.checkpoint.label}」`);
			setCheckpointDraft(null);
		} catch (error) {
			setCheckpointDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	const removeCheckpoint = async () => {
		if (checkpointDraft === null) return;
		setCheckpointDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			if (onDeleteCheckpoint !== undefined) {
				const ok = await onDeleteCheckpoint(checkpointDraft.nodeId);
				if (ok) setCheckpointDraft(null);
				else {
					setCheckpointDraft((prev) =>
						prev === null ? null : { ...prev, busy: false },
					);
				}
				return;
			}
			const res = await api.deleteStoryCheckpoint(
				storyId,
				checkpointDraft.nodeId,
			);
			setLocalCheckpoints(res.checkpoints);
			toast("已删除存档点");
			setCheckpointDraft(null);
		} catch (error) {
			setCheckpointDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	const confirmForkStory = async () => {
		if (forkDraft === null) return;
		setForkDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			const trimmedTitle = forkDraft.title.trim();
			const result =
				onForkStory !== undefined
					? await onForkStory(
							forkDraft.nodeId,
							trimmedTitle.length > 0 ? trimmedTitle : undefined,
						)
					: await api.forkStoryAtNode(
							storyId,
							forkDraft.nodeId,
							trimmedTitle.length > 0 ? { title: trimmedTitle } : {},
						);
			if (result === null) {
				setForkDraft((prev) =>
					prev === null ? null : { ...prev, busy: false },
				);
				return;
			}
			if (onForkStory === undefined) {
				toast(`已分叉为新故事「${result.story.title}」`);
			}
			setForkDraft((prev) =>
				prev === null ? null : { ...prev, busy: false, result },
			);
		} catch (error) {
			setForkDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	// 通过稳定 ref 分发回调，确保 React.memo 历史楼层行不因回调引用变化而被迫重绘。
	const handlersRef = useRef({
		storyId,
		session,
		onOpenBookmarks,
		copyFloorText,
		captureSelectionBeforeClick,
		startFix,
		inspectProseSelection,
		undo,
		reroll,
		submitFix,
		toggleRawView,
		openCheckpointDialog,
		openForkDialog,
	});
	handlersRef.current = {
		storyId,
		session,
		onOpenBookmarks,
		copyFloorText,
		captureSelectionBeforeClick,
		startFix,
		inspectProseSelection,
		undo,
		reroll,
		submitFix,
		toggleRawView,
		openCheckpointDialog,
		openForkDialog,
	};

	const rowActions = useMemo<FloorRowActions>(
		() => ({
			switchBranch: (targetNodeId) =>
				handlersRef.current.session.switchBranch(targetNodeId),
			createSwipeCandidate: (nodeId, text) =>
				handlersRef.current.session.createSwipeCandidate(nodeId, text),
			editNodeCandidate: (nodeId, text) =>
				handlersRef.current.session.editNodeCandidate(nodeId, text),
			retryNode: (nodeId) => handlersRef.current.session.retryNode(nodeId),
			copyFloorText: (raw) => handlersRef.current.copyFloorText(raw),
			toggleMoreMenu: (nodeId) =>
				setMoreActsNodeId((current) => (current === nodeId ? null : nodeId)),
			closeMoreMenu: () => setMoreActsNodeId(null),
			touchNode: (nodeId) => setTouchedNodeId(nodeId),
			branchHere: (nodeId, no) =>
				void handlersRef.current.session.branchHere(nodeId, no),
			openBookmarks: () => handlersRef.current.onOpenBookmarks?.(),
			setNotesOn: (on) => handlersRef.current.session.setNotesOn(on),
			setWhyOpen: (updater) => handlersRef.current.session.setWhyOpen(updater),
			toggleFloorBookmark: (nodeId, floorNo, raw) =>
				handlersRef.current.session.toggleFloorBookmark(nodeId, floorNo, raw),
			captureSelectionBeforeClick: (nodeId, nodeRaw) =>
				handlersRef.current.captureSelectionBeforeClick(nodeId, nodeRaw),
			startFix: (nodeId) => handlersRef.current.startFix(nodeId),
			organizeImages: (nodeId) =>
				handlersRef.current.session.organizeImages(nodeId),
			openContextFull: (nodeId) =>
				handlersRef.current.session.openContextFull(nodeId),
			inspectProseSelection: (nodeId, raw, proseEl) =>
				handlersRef.current.inspectProseSelection(nodeId, raw, proseEl),
			sendChoice: (choice) => handlersRef.current.session.send(choice, null),
			reloadPath: () => handlersRef.current.session.reloadPath(),
			toggleTtsParagraph: (nodeId, paragraphIndex, text, speaker) =>
				ttsControllerRef.current?.toggleParagraph(
					nodeId,
					paragraphIndex,
					text,
					speaker,
				),
			revealHidden: (nodeId) =>
				setRevealedHidden((previous) => {
					const next = new Set(previous);
					next.add(nodeId);
					return next;
				}),
			hideRevealed: (nodeId) =>
				setRevealedHidden((previous) => {
					const next = new Set(previous);
					next.delete(nodeId);
					return next;
				}),
			toggleRawView: (nodeId) => handlersRef.current.toggleRawView(nodeId),
			setText: (text) => handlersRef.current.session.setText(text),
			refresh: () => handlersRef.current.session.refresh(),
			onSandboxRejected: (rejection) => {
				if (rejection.kind === "network") {
					try {
						const targetUrl = new URL(rejection.target);
						const host = (
							targetUrl.port ? targetUrl.host : targetUrl.hostname
						).toLowerCase();
						if (host !== "" && !isVirtualSandboxDomain(host)) {
							handlersRef.current.session.addBlockedDomain(host);
						}
					} catch {
						// 忽略非 URL 目标。
					}
				}
				api
					.recordSandboxRejection(handlersRef.current.storyId, {
						nodeId: rejection.nodeId,
						renderer: rejection.renderer,
						kind: rejection.kind,
						target: rejection.target,
						reason: rejection.reason,
					})
					.catch(() => {});
			},
			toggleNotes: (nodeId) => handlersRef.current.session.toggleNotes(nodeId),
			setUndoFor: (key) => setUndoFor(key),
			undo: (nodeId, rewrite) => void handlersRef.current.undo(nodeId, rewrite),
			reroll: (reason, label) => handlersRef.current.reroll(reason, label),
			setFix: (next) => setFix(next),
			setFixText: (value) => setFixText(value),
			submitFix: () => void handlersRef.current.submitFix(),
			openCheckpointDialog: (nodeId, floorNo) =>
				handlersRef.current.openCheckpointDialog(nodeId, floorNo),
			openForkDialog: (nodeId, floorNo) =>
				handlersRef.current.openForkDialog(nodeId, floorNo),
		}),
		[],
	);

	// 键盘 ← / → 在末楼多候选间切换；忽略输入框与弹层开启态。
	useEffect(() => {
		if (busy || lastId === null) return;
		const siblingIds = collectSiblingIds(tree.data, lastId);
		if (siblingIds.length <= 1) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				(event.key !== "ArrowLeft" && event.key !== "ArrowRight")
			) {
				return;
			}
			const active = document.activeElement;
			if (
				active instanceof HTMLElement &&
				(active.tagName === "INPUT" ||
					active.tagName === "TEXTAREA" ||
					active.tagName === "SELECT" ||
					active.isContentEditable)
			) {
				return;
			}
			if (
				document.querySelector(
					'.scrim, [role="dialog"], [role="menu"], dialog[open], .dockwrap.open',
				) !== null
			) {
				return;
			}
			const idx = siblingIds.indexOf(lastId);
			if (idx < 0) return;
			const nextIdx = event.key === "ArrowLeft" ? idx - 1 : idx + 1;
			const targetId = siblingIds[nextIdx];
			if (targetId === undefined) return;
			event.preventDefault();
			void session.switchBranch(targetId);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [busy, lastId, tree.data, session.switchBranch]);

	// 移动端触屏拖动手柄选词会触发 selectionchange 而非 mouseup，防抖同步划词浮条。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 nodes 查找当前选中所属楼层
	useEffect(() => {
		let timer: number | undefined;
		const onSelectionChange = () => {
			if (timer !== undefined) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				const sel = window.getSelection();
				if (sel === null || sel.isCollapsed) return;
				const anchor = sel.anchorNode;
				const el =
					anchor instanceof HTMLElement
						? anchor
						: (anchor?.parentElement ?? null);
				const proseEl = el?.closest<HTMLElement>(".prose[data-node-id]");
				if (proseEl === null || proseEl === undefined) return;
				const targetNodeId = proseEl.dataset.nodeId;
				if (!targetNodeId) return;
				const matched = nodes.find((item) => item.id === targetNodeId);
				if (matched === undefined) return;
				inspectProseSelection(matched.id, matched.raw, proseEl);
			}, 140);
		};
		document.addEventListener("selectionchange", onSelectionChange);
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [nodes]);

	const tailNodeId = nodes.at(-1)?.id ?? null;
	const hasStreamError = streaming?.error != null;

	return (
		<>
			<div id="script">
				{hiddenCount > 0 || path.data?.hasMore ? (
					<div className="flr-window-bar" aria-label="加载更早楼层">
						<button
							type="button"
							className="btn ghost sm older"
							onClick={() => {
								if (hiddenCount > 0) {
									expandScrollHeightRef.current =
										document.documentElement.scrollHeight;
									setVisibleWindowCount((count) =>
										Math.min(nodes.length, count + FLOOR_WINDOW_STEP),
									);
									return;
								}
								setVisibleWindowCount(
									(count) => Math.max(count, nodes.length) + PAGE,
								);
								session.loadOlder();
							}}
						>
							更早的楼层
						</button>
						{hiddenCount > FLOOR_WINDOW_STEP ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									expandScrollHeightRef.current =
										document.documentElement.scrollHeight;
									setVisibleWindowCount(nodes.length);
								}}
							>
								显示全部
							</button>
						) : null}
					</div>
				) : null}
				{path.loading && path.data === null ? (
					<p className="v4empty" style={{ padding: "24px 28px" }}>
						正在读取故事内容…
					</p>
				) : null}
				{nodes.length === 0 && path.data !== null && streaming === null ? (
					<div className="play-welcome" aria-label="空白故事引导">
						<h3>故事尚未开篇</h3>
						<p className="muted">
							{session.needsModel
								? "请先前往「全局设置」连接写作模型；连接完成后，你可以直接在下方输入行动，或点击右下角「继续生成」由模型写出开场。"
								: "直接在下方输入你的行动或对话，或点击右下角「继续生成」由模型写出开场。"}
						</p>
						<div className="welcome-actions">
							{session.needsModel ? (
								<TLink className="btn gold sm" to="/settings">
									前往配置模型 →
								</TLink>
							) : null}
							{onOpenSessionZero !== undefined ? (
								<button
									type="button"
									className={session.needsModel ? "btn sm" : "btn gold sm"}
									onClick={onOpenSessionZero}
								>
									开局设定
								</button>
							) : null}
							{showSessionZeroSkip && onSkipSessionZero !== undefined ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={onSkipSessionZero}
								>
									跳过
								</button>
							) : null}
							<TLink
								className="btn ghost sm"
								to={`/stories/${encodeURIComponent(storyId)}/lore`}
							>
								补充世界设定
							</TLink>
						</div>
					</div>
				) : null}
				{visibleNodes.map((node, index) => {
					const meta = metaById.get(node.id);
					const siblingIds =
						siblingIdsByParent.get(node.parentId) ?? EMPTY_DOMAINS;
					const menuOpen = moreActsNodeId === node.id;
					const touched = touchedNodeId === node.id;
					const checkpoint = effectiveCheckpoints[node.id];
					const isTailRegion = index >= visibleNodes.length - TAIL_EAGER_COUNT;
					if (node.role === "user") {
						const isTailUser = node.id === tailNodeId;
						const showGenerateReply = isTailUser && !busy && !hasStreamError;
						return (
							<MemoUserFloorRow
								key={node.id}
								storyId={storyId}
								node={node}
								meta={meta}
								siblingIds={siblingIds}
								busy={busy}
								showGenerateReply={showGenerateReply}
								menuOpen={menuOpen}
								touched={touched}
								checkpoint={checkpoint}
								deferred={!isTailRegion && !menuOpen}
								actions={rowActions}
							/>
						);
					}
					if (node.role !== "assistant") return null;
					const isLastAssistant = node.id === lastId;
					const isJumped = session.jumpedNodeId === node.id;
					const activeFix = fix?.nodeId === node.id ? fix : null;
					const activeUndoKey = undoFor?.startsWith(`${node.id}:`)
						? undoFor
						: null;
					const frame = rendered.get(node.id);
					const deferred =
						!isTailRegion && !isJumped && !menuOpen && activeFix === null;
					return (
						<MemoAssistantFloorRow
							key={node.id}
							storyId={storyId}
							node={node}
							meta={meta}
							parsedItems={parsed.get(node.id) ?? EMPTY_BLOCKS}
							frame={frame}
							siblingIds={siblingIds}
							busy={busy}
							isLastAssistant={isLastAssistant}
							lastRef={isLastAssistant ? lastRef : undefined}
							statusOn={statusOn}
							visualStageEnabled={session.visualStageEnabled}
							workflows={workflows}
							sandboxData={frame !== undefined ? sandbox.data : null}
							headNodeId={frame !== undefined ? session.headNodeId : null}
							headRevision={
								frame !== undefined
									? (session.headRevision ?? undefined)
									: undefined
							}
							menuOpen={menuOpen}
							touched={touched}
							isBookmarked={bookmarkIdSet.has(node.id)}
							checkpoint={checkpoint}
							isJumped={isJumped}
							isNotesOpen={openNotes.has(node.id)}
							isHiddenRevealed={revealedHidden.has(node.id)}
							isRawView={rawViewNodeIds.has(node.id)}
							isOrganizing={organizing.has(node.id)}
							imageHintText={
								imageHint?.nodeId === node.id ? imageHint.text : null
							}
							whyOpen={isLastAssistant && whyOpen}
							activeUndoKey={activeUndoKey}
							activeFix={activeFix}
							fixText={activeFix !== null ? fixText : ""}
							fixBusy={activeFix !== null ? fixBusy : false}
							ttsActive={session.ttsActive}
							ttsActiveParagraph={
								session.ttsActive && ttsPlayback?.nodeId === node.id
									? ttsPlayback.paragraphIndex
									: null
							}
							ttsStatus={
								session.ttsActive && ttsPlayback?.nodeId === node.id
									? ttsPlayback.status
									: null
							}
							ttsSpeakers={
								session.ttsActive ? ttsAttributions.get(node.id) : undefined
							}
							deferred={deferred}
							actions={rowActions}
						/>
					);
				})}
				{selectionPop !== null && !busy ? (
					<SelectionRewritePopover
						selection={selectionPop}
						disabled={busy}
						onChoose={(mode) => {
							startFix(selectionPop.nodeId, {
								quote: selectionPop.quote,
								mode,
								...(selectionPop.range === undefined
									? {}
									: { range: selectionPop.range }),
							});
						}}
						onDirectEdit={(replacement) =>
							applySelectionDirectEdit(selectionPop, replacement)
						}
						onDirectDelete={() => applySelectionDirectEdit(selectionPop, "")}
						onViewRaw={() => {
							toggleRawView(selectionPop.nodeId);
							setSelectionPop(null);
							window.getSelection()?.removeAllRanges();
						}}
						onDismiss={() => setSelectionPop(null)}
					/>
				) : null}
				{streaming === null ? (
					<Opening
						storyId={storyId}
						tick={dockTick}
						busy={busy}
						needsModel={session.needsModel}
						onChanged={session.refresh}
					/>
				) : (
					<StreamingFloorSection
						nodes={nodes}
						streaming={streaming}
						statusOn={statusOn}
						lastRef={lastRef}
						onDismiss={() => setStreaming(null)}
					/>
				)}
				<div ref={session.bottomRef} aria-hidden="true" />
			</div>
			{checkpointDraft !== null ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div
					className="scrim"
					onClick={(event) => {
						if (event.target === event.currentTarget && !checkpointDraft.busy) {
							setCheckpointDraft(null);
						}
					}}
				>
					<div
						className="card"
						// biome-ignore lint/a11y/useSemanticElements: 受控弹窗按状态挂载
						role="dialog"
						aria-modal="true"
						aria-label={
							checkpointDraft.existing ? "管理命名存档点" : "设为命名存档点"
						}
						style={{
							width: "min(440px, 100%)",
							padding: 18,
							background: "var(--sheet)",
							boxShadow: "var(--lift)",
							display: "grid",
							gap: 12,
						}}
					>
						<form
							style={{ display: "grid", gap: 12 }}
							onSubmit={(event) => {
								event.preventDefault();
								void submitCheckpoint();
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
								}}
							>
								<h3 style={{ margin: 0 }}>
									{checkpointDraft.existing ? "管理存档点" : "设为存档点"}
									{checkpointDraft.floorNo !== undefined
										? ` · 第 ${checkpointDraft.floorNo} 楼`
										: ""}
								</h3>
								<button
									type="button"
									className="btn ghost sm"
									disabled={checkpointDraft.busy}
									onClick={() => setCheckpointDraft(null)}
								>
									关闭
								</button>
							</div>
							<p className="muted" style={{ margin: 0, fontSize: 13 }}>
								为该楼层标记易识别的名称，方便在分支树中筛选、回跳或分叉。
							</p>
							<label style={{ display: "grid", gap: 6 }}>
								<span className="muted" style={{ fontSize: 13 }}>
									存档点名称
								</span>
								<input
									type="text"
									className="v4in"
									maxLength={80}
									placeholder="例：城门决裂前 / 进入藏书室"
									value={checkpointDraft.label}
									disabled={checkpointDraft.busy}
									onChange={(event) =>
										setCheckpointDraft((prev) =>
											prev === null
												? null
												: { ...prev, label: event.target.value, error: null },
										)
									}
									onKeyDown={(event) => {
										if (event.key === "Enter" && isImeComposing(event)) {
											event.preventDefault();
										}
									}}
								/>
							</label>
							{checkpointDraft.error !== null ? (
								<div className="v4err" role="alert">
									{checkpointDraft.error}
								</div>
							) : null}
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									justifyContent: "space-between",
									gap: 8,
								}}
							>
								{checkpointDraft.existing ? (
									<button
										type="button"
										className="btn ghost sm danger-text"
										disabled={checkpointDraft.busy}
										onClick={() => void removeCheckpoint()}
									>
										取消存档点
									</button>
								) : (
									<span />
								)}
								<div style={{ display: "flex", gap: 8 }}>
									<button
										type="button"
										className="btn ghost sm"
										disabled={checkpointDraft.busy}
										onClick={() => setCheckpointDraft(null)}
									>
										取消
									</button>
									<button
										type="submit"
										className="btn gold sm"
										disabled={
											checkpointDraft.busy ||
											checkpointDraft.label.trim().length === 0
										}
									>
										{checkpointDraft.busy ? "保存中…" : "保存存档点"}
									</button>
								</div>
							</div>
						</form>
					</div>
				</div>
			) : null}
			{forkDraft !== null ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div
					className="scrim"
					onClick={(event) => {
						if (event.target === event.currentTarget && !forkDraft.busy) {
							setForkDraft(null);
						}
					}}
				>
					<div
						className="card"
						// biome-ignore lint/a11y/useSemanticElements: 受控弹窗按状态挂载
						role="dialog"
						aria-modal="true"
						aria-label="从这里分叉为新故事"
						style={{
							width: "min(460px, 100%)",
							padding: 18,
							background: "var(--sheet)",
							boxShadow: "var(--lift)",
							display: "grid",
							gap: 12,
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
							}}
						>
							<h3 style={{ margin: 0 }}>
								{forkDraft.result !== null
									? "分叉故事已创建"
									: "从这里分叉为新故事"}
							</h3>
							<button
								type="button"
								className="btn ghost sm"
								disabled={forkDraft.busy}
								onClick={() => setForkDraft(null)}
							>
								关闭
							</button>
						</div>
						{forkDraft.result !== null ? (
							<>
								<p style={{ margin: 0 }}>
									已创建独立故事「{forkDraft.result.story.title}
									」（包含从开局至第 {forkDraft.result.origin.floor} 楼，共{" "}
									{forkDraft.result.nodeCount} 楼，并保留原故事回链）。
								</p>
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										justifyContent: "flex-end",
										gap: 8,
									}}
								>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setForkDraft(null)}
									>
										留在当前故事
									</button>
									{onOpenStory !== undefined ? (
										<button
											type="button"
											className="btn gold sm"
											onClick={() => {
												const targetId = forkDraft.result?.story.id;
												setForkDraft(null);
												if (targetId !== undefined) onOpenStory(targetId);
											}}
										>
											打开新故事
										</button>
									) : (
										<TLink
											className="btn gold sm"
											to={`/stories/${encodeURIComponent(forkDraft.result.story.id)}/play`}
											onClick={() => setForkDraft(null)}
										>
											打开新故事
										</TLink>
									)}
								</div>
							</>
						) : (
							<form
								style={{ display: "grid", gap: 12 }}
								onSubmit={(event) => {
									event.preventDefault();
									void confirmForkStory();
								}}
							>
								<p className="muted" style={{ margin: 0, fontSize: 13 }}>
									将从
									{forkDraft.floorNo !== undefined
										? `第 ${forkDraft.floorNo} 楼`
										: "当前楼层"}
									复制开局至此处的有效主线楼层、角色、世界设定与当前状态为独立新故事。原故事与后续分支保持不变。
								</p>
								<label style={{ display: "grid", gap: 6 }}>
									<span className="muted" style={{ fontSize: 13 }}>
										新故事标题
									</span>
									<input
										type="text"
										className="v4in"
										maxLength={200}
										value={forkDraft.title}
										disabled={forkDraft.busy}
										onChange={(event) =>
											setForkDraft((prev) =>
												prev === null
													? null
													: { ...prev, title: event.target.value, error: null },
											)
										}
										onKeyDown={(event) => {
											if (event.key === "Enter" && isImeComposing(event)) {
												event.preventDefault();
											}
										}}
									/>
								</label>
								{forkDraft.error !== null ? (
									<div className="v4err" role="alert">
										{forkDraft.error}
									</div>
								) : null}
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										justifyContent: "flex-end",
										gap: 8,
									}}
								>
									<button
										type="button"
										className="btn ghost sm"
										disabled={forkDraft.busy}
										onClick={() => setForkDraft(null)}
									>
										取消
									</button>
									<button
										type="submit"
										className="btn gold sm"
										disabled={forkDraft.busy}
									>
										{forkDraft.busy ? "分叉中…" : "确认分叉"}
									</button>
								</div>
							</form>
						)}
					</div>
				</div>
			) : null}
			{unallowedBlocked.length > 0 && !sandboxDismissed ? (
				<output className="sandbox-notice">
					<div className="sandbox-notice-head">
						<strong>
							{unallowedBlocked.length === 1
								? `卡片请求加载外部域名（${unallowedBlocked[0]}），已按安全沙箱拦截`
								: `卡片请求了 ${unallowedBlocked.length} 个外部域名，已按安全沙箱拦截`}
						</strong>
						<span>请按分组逐项勾选确认需要放行的权限（默认全部拦截）：</span>
					</div>
					<div className="sandbox-notice-checklist">
						{(
							[
								[
									"media",
									"图片与媒体",
									"仅允许加载图片、音视频与字体，禁止脚本与网络请求",
								],
								[
									"cdn",
									"脚本与样式",
									"仅允许 HTTPS 加载外部脚本与样式，禁止向该域名发网络请求",
								],
								[
									"api",
									"网络请求（高风险）",
									"允许卡片向该域名发起网络通信，始终禁止内网地址",
								],
							] as const
						).map(([group, title, desc]) => (
							<div key={group} className="sandbox-notice-group">
								<div className="sandbox-notice-group-meta">
									<strong>{title}</strong>
									<span className="muted">{desc}</span>
								</div>
								<div className="sandbox-notice-domains">
									{unallowedBlocked.map((domain) => {
										const checked =
											selectedSandboxPerms[domain]?.[group] === true;
										return (
											<label
												key={`${group}:${domain}`}
												className="sandbox-notice-check"
											>
												<input
													type="checkbox"
													checked={checked}
													disabled={
														applyingSandboxPerms || allowingDomain !== null
													}
													onChange={(event) => {
														const nextChecked = event.target.checked;
														setSelectedSandboxPerms((prev) => ({
															...prev,
															[domain]: {
																...(prev[domain] ?? {}),
																[group]: nextChecked,
															},
														}));
													}}
												/>
												<span>{domain}</span>
											</label>
										);
									})}
								</div>
							</div>
						))}
					</div>
					<div className="sandbox-notice-actions">
						<button
							type="button"
							className="btn sm gold"
							disabled={
								applyingSandboxPerms ||
								allowingDomain !== null ||
								!unallowedBlocked.some((domain) => {
									const groups = selectedSandboxPerms[domain];
									return (
										groups !== undefined &&
										(groups.media === true ||
											groups.cdn === true ||
											groups.api === true)
									);
								})
							}
							onClick={() => {
								const tasks: { domain: string; group: SandboxDomainGroup }[] =
									[];
								for (const domain of unallowedBlocked) {
									const groups = selectedSandboxPerms[domain];
									if (groups === undefined) continue;
									for (const group of ["media", "cdn", "api"] as const) {
										if (groups[group] === true) {
											tasks.push({ domain, group });
										}
									}
								}
								if (tasks.length === 0) return;
								setApplyingSandboxPerms(true);
								void (async () => {
									try {
										for (const item of tasks) {
											await session.allowBlockedDomain(item.domain, item.group);
										}
										setSelectedSandboxPerms({});
									} finally {
										setApplyingSandboxPerms(false);
									}
								})();
							}}
						>
							{applyingSandboxPerms || allowingDomain !== null
								? "放行中…"
								: "确认放行所选权限"}
						</button>
						<button
							type="button"
							className="btn sm"
							disabled={
								session.trustingPublicAssets ||
								applyingSandboxPerms ||
								allowingDomain !== null
							}
							onClick={() =>
								void session.trustPublicSandboxAssets(unallowedBlocked)
							}
						>
							{session.trustingPublicAssets ? "处理中…" : "允许图片与脚本资源"}
						</button>
						<TLink
							className="btn ghost sm"
							to={`/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`}
						>
							管理权限
						</TLink>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setSandboxDismissed(true)}
						>
							忽略
						</button>
					</div>
				</output>
			) : !sandboxDismissed &&
				sandbox.data !== null &&
				(() => {
					const sandboxEnabled =
						sandbox.data.sandboxEnabled ?? sandbox.data.renderers.length > 0;
					const hasCardFrontend =
						sandbox.data.hasCardFrontend ??
						(sandbox.data.renderers.length > 0 ||
							sandbox.data.detectedDomains.length > 0);
					if (!hasCardFrontend) return false;
					if (!sandboxEnabled) return true;
					return (
						partitionPublicAssetSuggestions(
							sandbox.data.detectedDomainSuggestions,
							sandbox.data.allowedDomainGroups,
						).pendingPublicCount > 0
					);
				})() ? (
				<CardFrontendBanner
					compact
					storyId={storyId}
					sandboxEnabled={
						sandbox.data.sandboxEnabled ?? sandbox.data.renderers.length > 0
					}
					detectedDomainSuggestions={sandbox.data.detectedDomainSuggestions}
					allowedDomainGroups={sandbox.data.allowedDomainGroups}
					onApplied={() => {
						sandbox.reload();
					}}
					onDismiss={() => setSandboxDismissed(true)}
				/>
			) : null}
		</>
	);
}
