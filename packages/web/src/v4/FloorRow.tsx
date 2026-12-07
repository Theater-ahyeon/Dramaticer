import type { RerollReason } from "@dramaticer/core";
import type {
	DisplayedContent,
	FloorRenderView,
	ImageWorkflowsView,
	StoryCheckpointView,
	StoryFloorsView,
	StoryPath,
	StorySandboxView,
	TtsAttributedParagraph,
} from "@dramaticer/protocol";
import { type RefObject, Suspense, lazy, memo, useMemo } from "react";
import type { FloorFrameRejection } from "../components/chat/FloorFrame";
import { type FixDraftState, FloorFixForm } from "./FloorActionDialogs";
import { FloorImageList } from "./FloorImages";
import { Prose, type ProseTtsProps } from "./FloorProse";
import { AssistantFloorToolbar, UserFloorToolbar } from "./FloorRowToolbar";
import { extractCleanProse } from "./play-bookmarks";
import { WHY } from "./play-session-types";
import type { TtsPlaybackState } from "./tts-player";
import { TLink } from "./ui";
import { type FloorTtsStore, useFloorTtsNodeState } from "./useFloorTts";

const FloorFrame = lazy(() =>
	import("../components/chat/FloorFrame").then((m) => ({
		default: m.FloorFrame,
	})),
);

const EMPTY_DOMAINS: readonly string[] = [];

export type PathNode = StoryPath["nodes"][number];
export type FloorMeta = StoryFloorsView["floors"][number];
export type { FixDraftState };

export interface FloorRowActions {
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
			<UserFloorToolbar
				storyId={storyId}
				node={node}
				meta={meta}
				siblingIds={siblingIds}
				busy={busy}
				showGenerateReply={showGenerateReply}
				menuOpen={menuOpen}
				checkpoint={checkpoint}
				actions={actions}
			/>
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
	readonly ttsStore?: FloorTtsStore;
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
	ttsStore,
	deferred,
	actions,
}: AssistantFloorRowProps) {
	const cleanProse = useMemo(() => extractCleanProse(node.raw), [node.raw]);
	const hasRawDiff = cleanProse !== node.raw.trim();
	const storeTts = useFloorTtsNodeState(
		ttsActive ? ttsStore : undefined,
		node.id,
	);
	const resolvedTtsParagraph =
		ttsStore !== undefined ? storeTts.activeParagraph : ttsActiveParagraph;
	const resolvedTtsStatus =
		ttsStore !== undefined ? storeTts.status : ttsStatus;
	const resolvedTtsSpeakers =
		ttsStore !== undefined ? storeTts.speakers : ttsSpeakers;

	const ttsProps = useMemo<ProseTtsProps | undefined>(() => {
		if (!ttsActive) return undefined;
		return {
			activeParagraph: resolvedTtsParagraph,
			status: resolvedTtsStatus,
			speakers: resolvedTtsSpeakers,
			onToggleParagraph: (paragraphIndex, text, speaker) =>
				actions.toggleTtsParagraph(node.id, paragraphIndex, text, speaker),
		};
	}, [
		ttsActive,
		resolvedTtsParagraph,
		resolvedTtsStatus,
		resolvedTtsSpeakers,
		actions,
		node.id,
	]);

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
					<AssistantFloorToolbar
						storyId={storyId}
						node={node}
						meta={meta}
						cleanProse={cleanProse}
						hasRawDiff={hasRawDiff}
						siblingIds={siblingIds}
						busy={busy}
						isLastAssistant={isLastAssistant}
						visualStageEnabled={visualStageEnabled}
						menuOpen={menuOpen}
						isBookmarked={isBookmarked}
						checkpoint={checkpoint}
						isRawView={isRawView}
						isOrganizing={isOrganizing}
						whyOpen={whyOpen}
						actions={actions}
					/>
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
				<FloorFixForm
					nodeRaw={node.raw}
					activeFix={activeFix}
					fixText={fixText}
					fixBusy={fixBusy}
					onChangeFix={actions.setFix}
					onChangeFixText={actions.setFixText}
					onSubmit={actions.submitFix}
				/>
			) : null}
		</div>
	);
});
