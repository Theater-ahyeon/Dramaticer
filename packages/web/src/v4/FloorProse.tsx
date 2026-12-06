import type {
	DisplayedContent,
	ImageWorkflowRecord,
	NodeImage,
	TtsAttributedParagraph,
} from "@dramaticer/protocol";
import type { ReactNode } from "react";
import { BlockContent } from "../components/chat/BlockContent";
import { FloorImage } from "./FloorImages";
import {
	blockViewKind,
	contentRawLength,
	optionLinesOf,
	plainTextOf,
} from "./blocks";
import { isDialogueLine } from "./prose";

/** 导入记录里未被正则消费的元信息/补丁标签：仅在派生显示视图里折叠或清洗，不修改原文。 */
const FOLDABLE_RAW_BLOCK_RE =
	/<(UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|选择|[\w-]*planning[\w~-]*)[^>]*>([\s\S]*?)<\/\1>|<StatusPlaceHolderImpl\s*\/?>/gi;

const INLINE_MD_RE = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;

function renderInlineProse(trimmed: string, rawStart: number): ReactNode {
	INLINE_MD_RE.lastIndex = 0;
	if (!INLINE_MD_RE.test(trimmed)) return trimmed;
	INLINE_MD_RE.lastIndex = 0;
	const parts: ReactNode[] = [];
	let cursor = 0;
	let partIndex = 0;
	for (const match of trimmed.matchAll(INLINE_MD_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) {
			const plain = trimmed.slice(cursor, idx);
			parts.push(
				<span
					key={`t-${partIndex}`}
					data-raw-start={rawStart + cursor}
					data-raw-end={rawStart + idx}
				>
					{plain}
				</span>,
			);
			partIndex += 1;
		}
		if (match[1] !== undefined) {
			const innerStart = rawStart + idx + 2;
			parts.push(
				<strong
					key={`b-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[1].length}
				>
					{match[1]}
				</strong>,
			);
		} else if (match[2] !== undefined) {
			const innerStart = rawStart + idx + 1;
			parts.push(
				<em
					key={`i-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[2].length}
				>
					{match[2]}
				</em>,
			);
		}
		partIndex += 1;
		cursor = idx + match[0].length;
	}
	if (cursor < trimmed.length) {
		parts.push(
			<span
				key={`t-${partIndex}`}
				data-raw-start={rawStart + cursor}
				data-raw-end={rawStart + trimmed.length}
			>
				{trimmed.slice(cursor)}
			</span>,
		);
	}
	return parts;
}

function foldedTagLabel(tag: string): string {
	const low = tag.toLowerCase();
	if (low === "updatevariable" || low === "jsonpatch") return "状态更新记录";
	if (low === "progress") return "本轮进度摘要";
	if (
		low === "analysis" ||
		low.includes("planning") ||
		low === "thinking" ||
		low === "think" ||
		low === "reasoning" ||
		low === "thought"
	) {
		return "思考与规划";
	}
	if (low === "tucao") return "作者附注";
	if (low === "advice") return "剧情建议";
	if (low === "bbs_end") return "时间戳记";
	if (low === "current_event" || low === "status_block") return "当前事件状态";
	return tag;
}

interface TextSlice {
	readonly kind: "plain" | "fold" | "choices" | "skip";
	readonly text: string;
	readonly rawStart: number;
	readonly tag?: string;
}

function splitUnparsedMetaTags(text: string, baseOffset: number): TextSlice[] {
	FOLDABLE_RAW_BLOCK_RE.lastIndex = 0;
	if (!FOLDABLE_RAW_BLOCK_RE.test(text)) {
		return [{ kind: "plain", text, rawStart: baseOffset }];
	}
	FOLDABLE_RAW_BLOCK_RE.lastIndex = 0;
	const out: TextSlice[] = [];
	let cursor = 0;
	for (const match of text.matchAll(FOLDABLE_RAW_BLOCK_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) {
			out.push({
				kind: "plain",
				text: text.slice(cursor, idx),
				rawStart: baseOffset + cursor,
			});
		}
		const tag = match[1];
		const inner = match[2] ?? "";
		if (tag === undefined) {
			out.push({ kind: "skip", text: "", rawStart: baseOffset + idx });
		} else if (tag === "选择") {
			out.push({
				kind: "choices",
				text: inner,
				rawStart: baseOffset + idx,
				tag,
			});
		} else {
			out.push({
				kind: "fold",
				text: inner.trim(),
				rawStart: baseOffset + idx,
				tag,
			});
		}
		cursor = idx + match[0].length;
	}
	if (cursor < text.length) {
		out.push({
			kind: "plain",
			text: text.slice(cursor),
			rawStart: baseOffset + cursor,
		});
	}
	return out;
}

interface ParagraphCursor {
	count: number;
	rawOffset: number;
}

export interface ProseTtsProps {
	readonly activeParagraph: number | null;
	readonly status: "loading" | "playing" | null;
	readonly speakers?: ReadonlyMap<number, TtsAttributedParagraph>;
	readonly onToggleParagraph: (
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	) => void;
}

function buildProseElements(
	items: readonly DisplayedContent[],
	position: ParagraphCursor,
	ctx: {
		readonly keyPrefix: string;
		readonly nodeId: string | null;
		readonly hideStatus: boolean;
		readonly grouped: ReadonlyMap<number, NodeImage[]>;
		readonly renderImage: (image: NodeImage) => ReactNode;
		readonly onChooseOption?: (text: string) => void;
		readonly tts?: ProseTtsProps;
	},
): ReactNode[] {
	const out: ReactNode[] = [];
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		if (item === undefined) continue;
		const key = `${ctx.keyPrefix}-${index}`;
		if (item.kind === "text") {
			const baseOffset = position.rawOffset;
			position.rawOffset += item.text.length;
			let lineIndex = 0;
			const slices = splitUnparsedMetaTags(item.text, baseOffset);
			for (let sliceIdx = 0; sliceIdx < slices.length; sliceIdx += 1) {
				const slice = slices[sliceIdx];
				if (slice === undefined || slice.kind === "skip") continue;
				if (slice.kind === "fold") {
					if (slice.text.length === 0) continue;
					out.push(
						<details
							className="meta-fold"
							data-non-prose="true"
							key={`${key}-f-${sliceIdx}`}
						>
							<summary>{foldedTagLabel(slice.tag ?? "附注")}</summary>
							<pre>{slice.text}</pre>
						</details>,
					);
					continue;
				}
				if (slice.kind === "choices") {
					const opts = slice.text
						.split(/\n+/)
						.map((line) =>
							line
								.trim()
								.replace(/^\d+[|｜.、)\]]\s*/, "")
								.replace(/^[^|｜]{1,8}[|｜]\s*/, "")
								.trim(),
						)
						.filter((line) => line.length > 0);
					if (opts.length > 0) {
						out.push(
							<div
								className="inline-choices"
								data-non-prose="true"
								key={`${key}-c-${sliceIdx}`}
								aria-label="可选行动"
							>
								{opts.map((opt, optIdx) =>
									ctx.onChooseOption !== undefined ? (
										<button
											// biome-ignore lint/suspicious/noArrayIndexKey: 静态选项列表
											key={optIdx}
											type="button"
											className="chip"
											onClick={() => ctx.onChooseOption?.(opt)}
										>
											{opt}
										</button>
									) : (
										<span
											// biome-ignore lint/suspicious/noArrayIndexKey: 静态选项列表
											key={optIdx}
											className="chip"
										>
											{opt}
										</span>
									),
								)}
							</div>,
						);
					}
					continue;
				}
				const linePattern = /[^\n]+/g;
				for (const match of slice.text.matchAll(linePattern)) {
					const segment = match[0];
					const leadingWs = segment.length - segment.trimStart().length;
					const trimmed = segment.trim();
					if (trimmed.length === 0) continue;
					// 孤立的未闭合元标签行（如截断聊天里残留的 </progress> / </JSONPatch>）隐藏，不污染阅读。
					if (
						/^<\/?(?:UpdateVariable|JSONPatch|analysis|progress|tucao|advice|bbs_end|current_event|status_block|StatusPlaceHolderImpl|选择|[\w-]*planning[\w~-]*)\s*\/?>$/i.test(
							trimmed,
						)
					) {
						continue;
					}
					const rawStart = slice.rawStart + (match.index ?? 0) + leadingWs;
					const rawEnd = rawStart + trimmed.length;
					position.count += 1;
					const paragraphIndex = position.count;
					const pElement = (
						<p
							key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
							className={isDialogueLine(trimmed) ? "dlg" : undefined}
							data-raw-start={rawStart}
							data-raw-end={rawEnd}
						>
							{renderInlineProse(trimmed, rawStart)}
						</p>
					);
					if (ctx.tts === undefined) {
						out.push(pElement);
					} else {
						const speaker = ctx.tts.speakers?.get(paragraphIndex) ?? null;
						const isActive = ctx.tts.activeParagraph === paragraphIndex;
						const ttsState = isActive ? (ctx.tts.status ?? "playing") : "idle";
						const speakerLabel =
							speaker !== null ? speaker.speakerName : "旁白";
						const ttsControl = ctx.tts;
						out.push(
							<div
								className="prose-tts-row"
								key={`${key}-${lineIndex}`}
								data-paragraph-index={paragraphIndex}
							>
								{pElement}
								<button
									type="button"
									className="tts-p-btn"
									data-tts-state={ttsState}
									data-speaker={speakerLabel}
									aria-label={
										isActive
											? `停止朗读第 ${paragraphIndex} 段（${speakerLabel}）`
											: `朗读第 ${paragraphIndex} 段（${speakerLabel}）`
									}
									aria-pressed={isActive}
									onClick={() =>
										ttsControl.onToggleParagraph(
											paragraphIndex,
											trimmed,
											speaker,
										)
									}
								>
									<svg
										viewBox="0 0 16 16"
										width="14"
										height="14"
										aria-hidden="true"
									>
										{isActive ? (
											<rect
												x="4"
												y="4"
												width="8"
												height="8"
												rx="1"
												fill="currentColor"
											/>
										) : (
											<path d="M5 3.5v9l8-4.5-8-4.5z" fill="currentColor" />
										)}
									</svg>
								</button>
							</div>,
						);
					}
					lineIndex += 1;
					for (const image of ctx.grouped.get(position.count) ?? []) {
						out.push(ctx.renderImage(image));
					}
				}
			}
			continue;
		}
		const blockStart = position.rawOffset;
		const blockTotalLen = contentRawLength(item);
		const kind = blockViewKind(item);
		// 行动选项放到输入台上，不在正文里重复。
		if (kind === "options" || kind === "hidden") {
			position.rawOffset += blockTotalLen;
			continue;
		}
		if (kind === "status" && ctx.hideStatus) {
			position.rawOffset += blockTotalLen;
			continue;
		}
		if (kind === "status") {
			position.rawOffset += blockTotalLen;
			const pairs = plainTextOf(item.content)
				.split(/\n+/)
				.map((line) => line.trim())
				.filter((line) => line.length > 0)
				.map((line) => {
					const at = line.search(/[:：]/);
					return at < 0
						? { k: "", v: line }
						: { k: line.slice(0, at).trim(), v: line.slice(at + 1).trim() };
				});
			out.push(
				<ul
					className="statusline"
					data-non-prose="true"
					key={key}
					aria-label="状态"
				>
					{pairs.map((pair, pairIndex) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: 状态行没有稳定的 id
						<li key={pairIndex}>
							{pair.k === "" ? null : <span>{pair.k}</span>}
							{pair.v}
						</li>
					))}
				</ul>,
			);
			continue;
		}
		if (kind === "thinking") {
			position.rawOffset += blockTotalLen;
			out.push(
				<details data-non-prose="true" key={key}>
					<summary>思考</summary>
					{plainTextOf(item.content)}
				</details>,
			);
			continue;
		}
		if (kind === "background") {
			position.rawOffset += blockTotalLen;
			out.push(
				<details
					className="block block-background"
					data-non-prose="true"
					key={key}
				>
					<summary>幕后世界动态</summary>
					{plainTextOf(item.content)}
				</details>,
			);
			continue;
		}
		if (kind === "narration" || kind === "raw") {
			position.rawOffset += item.name.length + 2;
			out.push(
				...buildProseElements(item.content, position, {
					...ctx,
					keyPrefix: key,
				}),
			);
			if (item.complete) {
				position.rawOffset += item.name.length + 3;
			}
			continue;
		}
		position.rawOffset += blockTotalLen;
		out.push(
			<BlockContent
				key={key}
				items={[item]}
				nodeId={ctx.nodeId}
				onChooseOption={(_nodeId, choice) => ctx.onChooseOption?.(choice)}
				rawOffset={blockStart}
			/>,
		);
	}
	return out;
}

/**
 * 正文渲染。插图按段落序号插在对应段落之后；没有段落位置或超出段落数的
 * 插图排在楼层末尾。插件渲染的楼层由调用方把插图统一放到下方。
 */
export function Prose({
	items,
	nodeId,
	hideStatus = false,
	images = [],
	workflows = [],
	onImagesChanged,
	onChooseOption,
	cursor,
	tts,
}: {
	readonly items: readonly DisplayedContent[];
	readonly nodeId: string | null;
	/** 功能页关掉「状态面板」时不显示状态栏块。 */
	readonly hideStatus?: boolean;
	readonly images?: readonly NodeImage[];
	readonly workflows?: readonly ImageWorkflowRecord[];
	readonly onImagesChanged?: () => void;
	readonly onChooseOption?: (text: string) => void;
	/** 递归渲染内部块时共享同一份段落计数。 */
	readonly cursor?: ParagraphCursor;
	/** 仅在开启逐段朗读时传入，不改变 `<p>` 内文字偏移。 */
	readonly tts?: ProseTtsProps;
}) {
	const root = cursor === undefined;
	const position = cursor ?? { count: 0, rawOffset: 0 };
	const grouped = new Map<number, NodeImage[]>();
	for (const image of images) {
		const at = image.insertAfterParagraph;
		if (at === null) continue;
		const list = grouped.get(at);
		if (list === undefined) grouped.set(at, [image]);
		else list.push(image);
	}
	const renderImage = (image: NodeImage) => (
		<FloorImage
			key={image.id}
			image={image}
			workflows={workflows}
			onChanged={onImagesChanged ?? (() => {})}
		/>
	);
	const body = buildProseElements(items, position, {
		keyPrefix: "p",
		nodeId,
		hideStatus,
		grouped,
		renderImage,
		onChooseOption,
		tts,
	});

	return (
		<>
			{root ? (grouped.get(0) ?? []).map((image) => renderImage(image)) : null}
			{body}
			{root
				? images
						.filter(
							(image) =>
								image.insertAfterParagraph === null ||
								image.insertAfterParagraph > position.count,
						)
						.sort((left, right) => left.ordinal - right.ordinal)
						.map((image) => renderImage(image))
				: null}
		</>
	);
}

export function collectOptions(items: readonly DisplayedContent[]): string[] {
	const lines: string[] = [];
	for (const item of items) {
		if (item.kind !== "block") continue;
		if (blockViewKind(item) === "options") lines.push(...optionLinesOf(item));
		else lines.push(...collectOptions(item.content));
	}
	return lines;
}
