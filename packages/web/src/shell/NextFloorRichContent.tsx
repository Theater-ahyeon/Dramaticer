import { parseBlocks } from "@dramaticer/core/blocks";
import type {
	SandboxBridgeCapability,
	SandboxDomainGroups,
} from "@dramaticer/core/sandbox";
import {
	type DisplayedContent,
	type FloorRenderView,
	type NodeAttachmentView,
	type NodeImage,
	type StoryPathNode,
	toDisplayedBlocks,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	Suspense,
	lazy,
	memo,
	useCallback,
	useMemo,
	useState,
} from "react";
import { BlockContent } from "../components/chat/BlockContent";
import type { FloorFrameRejection } from "../components/chat/FloorFrame";
import { ImageZoom } from "../components/chat/ImageZoom";
import {
	type CompiledEntityMatcher,
	type EntityTextMatch,
	segmentTextWithEntities,
} from "../lib/entity-matcher";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { isCardBootStubFloor } from "../sandbox/story-sandbox-sync";
import { renderMarkdownText } from "./rich-markdown";
import { NEXT_TESTIDS } from "./testids";

const LazyFloorFrame = lazy(() =>
	import("../components/chat/FloorFrame").then((m) => ({
		default: m.FloorFrame,
	})),
);
const LazySandboxInlineFloorSlot = lazy(() =>
	import("../sandbox/StorySandboxLaunchers").then((m) => ({
		default: m.SandboxInlineFloorSlot,
	})),
);
const LazyCardBootStubFloorCard = lazy(() =>
	import("../sandbox/StorySandboxLaunchers").then((m) => ({
		default: m.CardBootStubFloorCard,
	})),
);

function normalizeThinkingBlocks(
	items: readonly DisplayedContent[],
): readonly DisplayedContent[] {
	return items.map((item) => {
		if (item.kind === "text") return item;
		const normalizedChildren = normalizeThinkingBlocks(item.content);
		const name =
			item.name === "think" ||
			item.name === "reasoning" ||
			item.name === "thought"
				? "thinking"
				: item.name;
		return { ...item, name, content: normalizedChildren };
	});
}

function readPersistedExtraThinking(node: StoryPathNode): string | null {
	const candidate = node as StoryPathNode & {
		readonly thinking?: unknown;
		readonly parsed?: { readonly thinking?: unknown };
	};
	if (typeof candidate.thinking === "string" && candidate.thinking.trim()) {
		return candidate.thinking.trim();
	}
	if (
		typeof candidate.parsed?.thinking === "string" &&
		candidate.parsed.thinking.trim()
	) {
		return candidate.parsed.thinking.trim();
	}
	return null;
}

function renderEntityAwareText(
	text: string,
	keyPrefix: string,
	entityUnderlines: boolean,
	entityMatcher: CompiledEntityMatcher,
	onEntityClick: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void,
	onEntityHover?: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void,
	onEntityHoverLeave?: () => void,
): ReactNode {
	if (!entityUnderlines || entityMatcher.size === 0) return text;
	const segments = segmentTextWithEntities(text, entityMatcher);
	return segments.map((seg) =>
		seg.kind === "text" ? (
			<span key={`${keyPrefix}-t-${seg.start}-${seg.end}`}>{seg.text}</span>
		) : (
			<button
				key={`${keyPrefix}-e-${seg.match.entityId}-${seg.match.start}`}
				type="button"
				className="next-entity-mark"
				onClick={(event) => {
					event.stopPropagation();
					onEntityClick(seg.match, { x: event.clientX, y: event.clientY });
				}}
				onMouseEnter={(event) => {
					onEntityHover?.(seg.match, { x: event.clientX, y: event.clientY });
				}}
				onMouseLeave={() => {
					onEntityHoverLeave?.();
				}}
				onFocus={(event) => {
					const rect = event.currentTarget.getBoundingClientRect?.();
					onEntityHover?.(seg.match, {
						x: rect ? rect.left : 120,
						y: rect ? rect.bottom : 120,
					});
				}}
			>
				{seg.match.matchedText}
			</button>
		),
	);
}

export interface FloorSandboxPolicy {
	readonly allowedDomainGroups: SandboxDomainGroups;
	readonly allowDynamicEval: boolean;
	readonly grantedCapabilities: readonly SandboxBridgeCapability[];
}

export interface NextFloorRichContentProps {
	readonly node: StoryPathNode;
	readonly floorIndex?: number;
	readonly totalFloors?: number;
	readonly storyId?: string;
	readonly headNodeId?: string | null;
	readonly headRevision?: number;
	readonly entityMatcher: CompiledEntityMatcher;
	readonly entityUnderlines: boolean;
	readonly floorRender?: FloorRenderView;
	readonly sandboxPolicy?: FloorSandboxPolicy;
	readonly onEntityClick: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void;
	readonly onEntityHover?: (
		match: EntityTextMatch,
		coords: { readonly x: number; readonly y: number },
	) => void;
	readonly onEntityHoverLeave?: () => void;
	readonly onChooseOption?: (nodeId: string, text: string) => void;
	readonly onSendMessage?: (text: string) => void;
	readonly onFillInput?: (text: string) => void;
	readonly onSandboxRejected?: (rejection: FloorFrameRejection) => void;
	readonly onFloorsMutated?: () => void;
}

/**
 * 富媒体楼层正文渲染器（W0-M4）：
 * - 复用核心 `parseBlocks` + `<BlockContent />` 渲染原生块与保留 `data-raw-start/end` 区间；
 * - 轻量安全 Markdown（零外部重包）+ 按需实体标记；
 * - 渲染持久化思考折叠（`<details>`）、用户多模态附件（`node.attachments`）与 AI 插图（`node.images`）；
 * - 启用楼层渲染器时按需懒加载 `<FloorFrame />`（严守 `allow-scripts`，零 `allow-same-origin`）。
 */
export const NextFloorRichContent = memo(function NextFloorRichContent({
	node,
	floorIndex,
	totalFloors,
	storyId,
	headNodeId,
	headRevision,
	entityMatcher,
	entityUnderlines,
	floorRender,
	sandboxPolicy,
	onEntityClick,
	onEntityHover,
	onEntityHoverLeave,
	onChooseOption,
	onSendMessage,
	onFillInput,
	onSandboxRejected,
	onFloorsMutated,
}: NextFloorRichContentProps) {
	const sandboxHost = useStorySandboxHost();
	const [zoomedSrc, setZoomedSrc] = useState<string | null>(null);
	const [showRawOverride, setShowRawOverride] = useState(false);
	const displayedItems = useMemo(
		() => normalizeThinkingBlocks(toDisplayedBlocks(parseBlocks(node.raw))),
		[node.raw],
	);
	const extraThinking = useMemo(() => readPersistedExtraThinking(node), [node]);
	const leafText = useCallback(
		(text: string, kp: string) =>
			renderEntityAwareText(
				text,
				kp,
				entityUnderlines,
				entityMatcher,
				onEntityClick,
				onEntityHover,
				onEntityHoverLeave,
			),
		[
			entityUnderlines,
			entityMatcher,
			onEntityClick,
			onEntityHover,
			onEntityHoverLeave,
		],
	);
	const renderRichText = useCallback(
		(text: string) => renderMarkdownText(text, leafText),
		[leafText],
	);
	const handleChoose = useCallback(
		(targetNodeId: string, optionText: string) => {
			if (onChooseOption) onChooseOption(targetNodeId, optionText);
			else onSendMessage?.(optionText);
		},
		[onChooseOption, onSendMessage],
	);

	const hasFloorFrame =
		Boolean(storyId) &&
		floorRender !== undefined &&
		floorRender.renderer !== null &&
		floorRender.html !== null &&
		floorRender.isHidden !== true;
	const inlineSlot = sandboxHost.enabled
		? sandboxHost.chatSlots.find(
				(s) =>
					s.nodeId === node.id ||
					(s.nodeId === "" &&
						floorIndex !== undefined &&
						s.messageId === floorIndex),
			)
		: undefined;
	const isBootStub =
		sandboxHost.enabled &&
		floorIndex === 0 &&
		totalFloors !== undefined &&
		isCardBootStubFloor(
			node.raw,
			totalFloors,
			sandboxHost.enabled,
			hasFloorFrame,
		);

	const proseBody = (
		<div
			className="next-floor-rich"
			data-testid={`${NEXT_TESTIDS.floorRichBodyPrefix}${node.id}`}
		>
			{extraThinking !== null ? (
				<details
					className="block block-thinking"
					data-non-prose="true"
					data-testid={`${NEXT_TESTIDS.floorThinkingPrefix}${node.id}`}
				>
					<summary>思考</summary>
					<div className="block-body">{extraThinking}</div>
				</details>
			) : null}
			<BlockContent
				items={displayedItems}
				nodeId={node.id}
				rawOffset={0}
				renderText={renderRichText}
				onChooseOption={handleChoose}
			/>
		</div>
	);

	const attachments: readonly NodeAttachmentView[] = node.attachments ?? [];
	const images: readonly NodeImage[] = node.images ?? [];

	return (
		<>
			{showRawOverride ? (
				<>
					{inlineSlot !== undefined || isBootStub || hasFloorFrame ? (
						<div className="next-row" style={{ marginBottom: "6px" }}>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								onClick={() => setShowRawOverride(false)}
							>
								返回原卡界面
							</button>
						</div>
					) : null}
					{proseBody}
				</>
			) : inlineSlot !== undefined ? (
				<Suspense fallback={proseBody}>
					<LazySandboxInlineFloorSlot
						nodeId={node.id}
						slot={inlineSlot}
						onExpand={() => sandboxHost.openHost(undefined, "modal")}
						onSplit={() => sandboxHost.openHost(undefined, "split")}
						onShowRaw={() => setShowRawOverride(true)}
					/>
				</Suspense>
			) : hasFloorFrame && storyId && floorRender ? (
				<div data-testid={`${NEXT_TESTIDS.floorFramePrefix}${node.id}`}>
					<Suspense fallback={proseBody}>
						<LazyFloorFrame
							storyId={storyId}
							render={floorRender}
							allowedDomainGroups={sandboxPolicy?.allowedDomainGroups}
							allowDynamicEval={sandboxPolicy?.allowDynamicEval}
							grantedCapabilities={sandboxPolicy?.grantedCapabilities}
							headNodeId={headNodeId}
							headRevision={headRevision}
							onSendMessage={onSendMessage ?? (() => {})}
							onFillInput={onFillInput ?? (() => {})}
							onRejected={onSandboxRejected ?? (() => {})}
							onFloorsMutated={onFloorsMutated}
						/>
					</Suspense>
				</div>
			) : isBootStub ? (
				<Suspense fallback={proseBody}>
					<LazyCardBootStubFloorCard
						hasVisibleUi={sandboxHost.hasVisibleUi}
						onOpenWizard={() => sandboxHost.openHost(undefined, "modal")}
						onShowRaw={() => setShowRawOverride(true)}
					/>
				</Suspense>
			) : (
				proseBody
			)}
			{attachments.length > 0 ? (
				<div
					className="next-floor-attachments"
					data-testid={`${NEXT_TESTIDS.floorAttachmentsPrefix}${node.id}`}
				>
					{attachments.map((att) =>
						att.mimeType.startsWith("image/") ? (
							<button
								key={att.id}
								type="button"
								className="next-floor-media-btn"
								onClick={(event) => {
									event.stopPropagation();
									setZoomedSrc(att.url);
								}}
							>
								<img
									src={att.url}
									alt={att.filename || "用户上传图片"}
									className="next-floor-attachment-img"
									loading="lazy"
								/>
							</button>
						) : (
							<a
								key={att.id}
								href={att.url}
								target="_blank"
								rel="noopener noreferrer"
								className="next-badge"
								onClick={(event) => event.stopPropagation()}
							>
								{att.filename || att.mediaBlobId}
							</a>
						),
					)}
				</div>
			) : null}
			{images.length > 0 ? (
				<div
					className="next-floor-images"
					data-testid={`${NEXT_TESTIDS.floorImagesPrefix}${node.id}`}
				>
					{images.map((img) =>
						img.status === "done" && img.url !== null ? (
							<figure key={img.id} className="next-floor-image">
								<button
									type="button"
									className="next-floor-media-btn"
									onClick={(event) => {
										event.stopPropagation();
										if (img.url) setZoomedSrc(img.url);
									}}
								>
									<img
										src={img.url}
										alt={img.title ?? "剧情插图"}
										className="next-floor-img"
										loading="lazy"
									/>
								</button>
								{img.title ? (
									<figcaption className="next-muted">{img.title}</figcaption>
								) : null}
							</figure>
						) : (
							<span key={img.id} className="next-badge">
								{img.status === "failed"
									? `插图生成失败${img.error ? `：${img.error}` : ""}`
									: "插图生成中…"}
							</span>
						),
					)}
				</div>
			) : null}
			{zoomedSrc !== null ? (
				<ImageZoom src={zoomedSrc} onClose={() => setZoomedSrc(null)} />
			) : null}
		</>
	);
});
