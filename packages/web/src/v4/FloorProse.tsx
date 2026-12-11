import type {
	DisplayedContent,
	ImageWorkflowRecord,
	NodeImage,
	TtsAttributedParagraph,
} from "@dramaticer/protocol";
import { Fragment, type ReactNode } from "react";
import { BlockContent } from "../components/chat/BlockContent";
import { FloorImage } from "./FloorImages";
import {
	blockViewKind,
	contentRawLength,
	optionLinesOf,
	plainTextOf,
} from "./blocks";
import {
	type CompiledEntityMatcher,
	matchEntitiesInText,
	segmentTextWithEntities,
} from "./entity-matcher";
import { isDialogueLine } from "./prose";
import {
	PROSE_HR_RE,
	foldedTagLabel,
	parseBubbleDialogueLine,
	parseSceneMarkerLine,
	shouldSkipProseLine,
	splitUnparsedMetaTags,
	stripUnclosedStreamingMeta,
} from "./prose-meta";
import { speakerHueIndex, speakerInitial } from "./reading-style";

export { stripUnclosedStreamingMeta };

const INLINE_TOKEN_RE =
	/<ruby>((?:[^<>\n]|<rp>[^<>\n]*<\/rp>|<rt>[^<>\n]+<\/rt>)+)<\/ruby>|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|`([^`\n]+)`/gi;

const RUBY_CHILD_RE = /<rp>([^<>\n]*)<\/rp>|<rt>([^<>\n]+)<\/rt>|([^<>\n]+)/gi;

const WHITELISTED_RUBY_RE =
	/<ruby>((?:[^<>\n]|<rp>[^<>\n]*<\/rp>|<rt>[^<>\n]+<\/rt>)+)<\/ruby>/gi;

function parseWhitelistedRubyNodes(
	inner: string,
	innerRawStart: number,
	keyPrefix: string,
): ReactNode[] | null {
	RUBY_CHILD_RE.lastIndex = 0;
	const children: ReactNode[] = [];
	let cursor = 0;
	let childIdx = 0;
	let hasRt = false;
	for (const childMatch of inner.matchAll(RUBY_CHILD_RE)) {
		const idx = childMatch.index ?? 0;
		if (idx !== cursor) return null;
		const full = childMatch[0];
		if (childMatch[1] !== undefined) {
			const textStart = innerRawStart + idx + 4;
			children.push(
				<rp
					key={`${keyPrefix}-rp-${childIdx}`}
					data-raw-start={textStart}
					data-raw-end={textStart + childMatch[1].length}
				>
					{childMatch[1]}
				</rp>,
			);
		} else if (childMatch[2] !== undefined) {
			hasRt = true;
			const textStart = innerRawStart + idx + 4;
			children.push(
				<rt
					key={`${keyPrefix}-rt-${childIdx}`}
					data-raw-start={textStart}
					data-raw-end={textStart + childMatch[2].length}
				>
					{childMatch[2]}
				</rt>,
			);
		} else if (childMatch[3] !== undefined) {
			const textStart = innerRawStart + idx;
			children.push(
				<span
					key={`${keyPrefix}-rb-${childIdx}`}
					data-raw-start={textStart}
					data-raw-end={textStart + childMatch[3].length}
				>
					{childMatch[3]}
				</span>,
			);
		}
		cursor = idx + full.length;
		childIdx += 1;
	}
	if (cursor !== inner.length || !hasRt) return null;
	return children;
}

/** 朗读文本派生活化：去掉合法白名单 `<ruby>` 的注音标记，只保留基字（不修改原文 I4/I8）。 */
function stripRubyForSpeech(text: string): string {
	WHITELISTED_RUBY_RE.lastIndex = 0;
	if (!WHITELISTED_RUBY_RE.test(text)) return text;
	WHITELISTED_RUBY_RE.lastIndex = 0;
	return text.replace(WHITELISTED_RUBY_RE, (full, inner: string) => {
		if (!/<rt>[^<>\n]+<\/rt>/i.test(inner)) return full;
		return inner
			.replace(/<rp>[^<>\n]*<\/rp>/gi, "")
			.replace(/<rt>[^<>\n]+<\/rt>/gi, "");
	});
}

export type ProseEntityClickHandler = (
	entityId: string,
	anchorEl: HTMLElement,
) => void;

/** 仅用于派生显示（I8）：为匹配到的实体词条包裹可交互下划线按钮，严格保留精确原文偏移。 */
function renderPlainWithEntities(
	text: string,
	rawStart: number,
	keyPrefix: string,
	entityMatcher?: CompiledEntityMatcher | null,
	onEntityClick?: ProseEntityClickHandler,
): ReactNode {
	if (
		entityMatcher === undefined ||
		entityMatcher === null ||
		entityMatcher.size === 0
	) {
		return text;
	}
	const segments = segmentTextWithEntities(text, entityMatcher);
	if (segments.length === 0) return text;
	if (segments.length === 1 && segments[0]?.kind === "text") return text;
	return segments.map((seg) => {
		if (seg.kind === "text") {
			return (
				<span
					key={`${keyPrefix}-et-${rawStart + seg.start}`}
					data-raw-start={rawStart + seg.start}
					data-raw-end={rawStart + seg.end}
				>
					{seg.text}
				</span>
			);
		}
		const { match } = seg;
		return (
			<button
				type="button"
				key={`${keyPrefix}-em-${rawStart + match.start}-${match.entityId}`}
				className="prose-entity-link"
				data-entity-id={match.entityId}
				data-entity-kind={match.kind}
				data-raw-start={rawStart + match.start}
				data-raw-end={rawStart + match.end}
				onClick={(event) => {
					if ((window.getSelection()?.toString() ?? "") !== "") return;
					event.stopPropagation();
					onEntityClick?.(match.entityId, event.currentTarget);
				}}
			>
				{match.matchedText}
			</button>
		);
	});
}

function renderSpanOrEntities(
	text: string,
	rawStart: number,
	key: string,
	entityMatcher?: CompiledEntityMatcher | null,
	onEntityClick?: ProseEntityClickHandler,
): ReactNode {
	const rendered = renderPlainWithEntities(
		text,
		rawStart,
		key,
		entityMatcher,
		onEntityClick,
	);
	if (typeof rendered === "string") {
		return (
			<span
				key={key}
				data-raw-start={rawStart}
				data-raw-end={rawStart + text.length}
			>
				{rendered}
			</span>
		);
	}
	return <Fragment key={key}>{rendered}</Fragment>;
}

function renderRubyOnly(
	text: string,
	rawStart: number,
	keyPrefix: string,
	entityMatcher?: CompiledEntityMatcher | null,
	onEntityClick?: ProseEntityClickHandler,
): ReactNode {
	WHITELISTED_RUBY_RE.lastIndex = 0;
	if (!WHITELISTED_RUBY_RE.test(text)) {
		return renderPlainWithEntities(
			text,
			rawStart,
			keyPrefix,
			entityMatcher,
			onEntityClick,
		);
	}
	WHITELISTED_RUBY_RE.lastIndex = 0;
	const parts: ReactNode[] = [];
	let cursor = 0;
	let partIndex = 0;
	for (const match of text.matchAll(WHITELISTED_RUBY_RE)) {
		const idx = match.index ?? 0;
		const full = match[0];
		const inner = match[1];
		const rubyNodes =
			inner === undefined
				? null
				: parseWhitelistedRubyNodes(
						inner,
						rawStart + idx + 6,
						`${keyPrefix}-r-${partIndex}`,
					);
		if (rubyNodes === null) continue;
		if (idx > cursor) {
			parts.push(
				renderSpanOrEntities(
					text.slice(cursor, idx),
					rawStart + cursor,
					`${keyPrefix}-t-${partIndex}`,
					entityMatcher,
					onEntityClick,
				),
			);
			partIndex += 1;
		}
		parts.push(
			<ruby
				key={`${keyPrefix}-ruby-${partIndex}`}
				data-raw-start={rawStart + idx}
				data-raw-end={rawStart + idx + full.length}
			>
				{rubyNodes}
			</ruby>,
		);
		partIndex += 1;
		cursor = idx + full.length;
	}
	if (parts.length === 0) {
		return renderPlainWithEntities(
			text,
			rawStart,
			keyPrefix,
			entityMatcher,
			onEntityClick,
		);
	}
	if (cursor < text.length) {
		parts.push(
			renderSpanOrEntities(
				text.slice(cursor),
				rawStart + cursor,
				`${keyPrefix}-t-${partIndex}`,
				entityMatcher,
				onEntityClick,
			),
		);
	}
	return parts;
}

function renderInlineProse(
	trimmed: string,
	rawStart: number,
	entityMatcher?: CompiledEntityMatcher | null,
	onEntityClick?: ProseEntityClickHandler,
): ReactNode {
	INLINE_TOKEN_RE.lastIndex = 0;
	if (!INLINE_TOKEN_RE.test(trimmed)) {
		return renderPlainWithEntities(
			trimmed,
			rawStart,
			"plain",
			entityMatcher,
			onEntityClick,
		);
	}
	INLINE_TOKEN_RE.lastIndex = 0;
	const parts: ReactNode[] = [];
	let cursor = 0;
	let partIndex = 0;
	for (const match of trimmed.matchAll(INLINE_TOKEN_RE)) {
		const idx = match.index ?? 0;
		const full = match[0];
		if (match[1] !== undefined) {
			const rubyNodes = parseWhitelistedRubyNodes(
				match[1],
				rawStart + idx + 6,
				`rb-${partIndex}`,
			);
			if (rubyNodes === null) continue;
			if (idx > cursor) {
				parts.push(
					renderSpanOrEntities(
						trimmed.slice(cursor, idx),
						rawStart + cursor,
						`t-${partIndex}`,
						entityMatcher,
						onEntityClick,
					),
				);
				partIndex += 1;
			}
			parts.push(
				<ruby
					key={`ruby-${partIndex}`}
					data-raw-start={rawStart + idx}
					data-raw-end={rawStart + idx + full.length}
				>
					{rubyNodes}
				</ruby>,
			);
			partIndex += 1;
			cursor = idx + full.length;
			continue;
		}
		if (idx > cursor) {
			const plain = trimmed.slice(cursor, idx);
			parts.push(
				renderSpanOrEntities(
					plain,
					rawStart + cursor,
					`t-${partIndex}`,
					entityMatcher,
					onEntityClick,
				),
			);
			partIndex += 1;
		}
		if (match[2] !== undefined) {
			const innerStart = rawStart + idx + 3;
			parts.push(
				<strong
					key={`bi-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[2].length}
				>
					<em>
						{renderRubyOnly(
							match[2],
							innerStart,
							`bi-${partIndex}`,
							entityMatcher,
							onEntityClick,
						)}
					</em>
				</strong>,
			);
		} else if (match[3] !== undefined) {
			const innerStart = rawStart + idx + 2;
			parts.push(
				<strong
					key={`b-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[3].length}
				>
					{renderRubyOnly(
						match[3],
						innerStart,
						`b-${partIndex}`,
						entityMatcher,
						onEntityClick,
					)}
				</strong>,
			);
		} else if (match[4] !== undefined) {
			const innerStart = rawStart + idx + 1;
			parts.push(
				<em
					key={`i-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[4].length}
				>
					{renderRubyOnly(
						match[4],
						innerStart,
						`i-${partIndex}`,
						entityMatcher,
						onEntityClick,
					)}
				</em>,
			);
		} else if (match[5] !== undefined) {
			const innerStart = rawStart + idx + 2;
			parts.push(
				<del
					key={`d-${partIndex}`}
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[5].length}
				>
					{renderRubyOnly(
						match[5],
						innerStart,
						`d-${partIndex}`,
						entityMatcher,
						onEntityClick,
					)}
				</del>,
			);
		} else if (match[6] !== undefined) {
			const innerStart = rawStart + idx + 1;
			parts.push(
				<code
					key={`c-${partIndex}`}
					className="prose-inline-code"
					data-raw-start={innerStart}
					data-raw-end={innerStart + match[6].length}
				>
					{match[6]}
				</code>,
			);
		}
		partIndex += 1;
		cursor = idx + full.length;
	}
	if (parts.length === 0) {
		return renderPlainWithEntities(
			trimmed,
			rawStart,
			"plain",
			entityMatcher,
			onEntityClick,
		);
	}
	if (cursor < trimmed.length) {
		parts.push(
			renderSpanOrEntities(
				trimmed.slice(cursor),
				rawStart + cursor,
				`t-${partIndex}`,
				entityMatcher,
				onEntityClick,
			),
		);
	}
	return parts;
}

interface ParagraphCursor {
	count: number;
	rawOffset: number;
}

export interface ProseTtsProps {
	readonly activeParagraph: number | null;
	readonly status: "loading" | "playing" | "paused" | null;
	readonly speakers?: ReadonlyMap<number, TtsAttributedParagraph>;
	readonly onToggleParagraph: (
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	) => void;
}

export interface SpeakableParagraph {
	readonly paragraphIndex: number;
	readonly text: string;
}

function extractLineSpeechText(trimmed: string): string {
	const bubble = parseBubbleDialogueLine(trimmed);
	if (bubble !== null) return stripRubyForSpeech(bubble.dialogue);
	const m = /^(?:#{2,4}\s+|>\s?|[-*•]\s+)(.+)$/.exec(trimmed);
	return stripRubyForSpeech(m?.[1] ?? trimmed);
}

/** 按与正文渲染完全一致的段落序号提取当前楼层可朗读段落（纯派生，不修改原文 I8）。 */
export function extractSpeakableParagraphs(
	items: readonly DisplayedContent[],
): SpeakableParagraph[] {
	const out: SpeakableParagraph[] = [];
	let count = 0;
	const walk = (list: readonly DisplayedContent[]) => {
		for (const item of list) {
			if (item.kind === "text") {
				for (const slice of splitUnparsedMetaTags(item.text, 0)) {
					if (slice.kind !== "plain") continue;
					let inFence = false;
					for (const match of slice.text.matchAll(/[^\n]+/g)) {
						const trimmed = match[0].trim();
						if (trimmed.length === 0) continue;
						if (trimmed.startsWith("```")) {
							inFence = !inFence;
							continue;
						}
						if (inFence) continue;
						if (
							shouldSkipProseLine(trimmed) ||
							PROSE_HR_RE.test(trimmed) ||
							parseSceneMarkerLine(trimmed) !== null
						) {
							continue;
						}
						count += 1;
						out.push({
							paragraphIndex: count,
							text: extractLineSpeechText(trimmed),
						});
					}
				}
				continue;
			}
			const kind = blockViewKind(item);
			if (kind === "narration" || kind === "raw") {
				walk(item.content);
			}
		}
	};
	walk(items);
	return out;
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
		readonly entityMatcher?: CompiledEntityMatcher | null;
		readonly onEntityClick?: ProseEntityClickHandler;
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
				const lineMatches = [...slice.text.matchAll(linePattern)];
				let inFence = false;
				let fenceLines: string[] = [];
				for (let li = 0; li < lineMatches.length; li += 1) {
					const match = lineMatches[li];
					if (match === undefined) continue;
					const segment = match[0];
					const leadingWs = segment.length - segment.trimStart().length;
					const trimmed = segment.trim();
					if (trimmed.length === 0) continue;
					// 代码围栏块（如科幻/系统日志），标记 data-non-prose 保持划词偏移准确。
					if (trimmed.startsWith("```")) {
						if (!inFence) {
							inFence = true;
							fenceLines = [];
						} else {
							inFence = false;
							out.push(
								<pre
									key={`${key}-code-${lineIndex}`}
									className="prose-code"
									data-non-prose="true"
								>
									<code>{fenceLines.join("\n")}</code>
								</pre>,
							);
							lineIndex += 1;
							fenceLines = [];
						}
						continue;
					}
					if (inFence) {
						fenceLines.push(segment);
						continue;
					}
					if (shouldSkipProseLine(trimmed)) continue;
					const sceneLabel = parseSceneMarkerLine(trimmed);
					if (sceneLabel !== null) {
						out.push(
							<div
								key={`${key}-sc-${lineIndex}`}
								className="prose-scene-tag"
								data-non-prose="true"
							>
								{sceneLabel}
							</div>,
						);
						lineIndex += 1;
						continue;
					}
					if (PROSE_HR_RE.test(trimmed)) {
						out.push(
							<hr
								key={`${key}-hr-${lineIndex}`}
								className="prose-hr"
								data-non-prose="true"
							/>,
						);
						lineIndex += 1;
						continue;
					}
					const rawStart = slice.rawStart + (match.index ?? 0) + leadingWs;
					const rawEnd = rawStart + trimmed.length;
					position.count += 1;
					const paragraphIndex = position.count;
					const bubble = parseBubbleDialogueLine(trimmed);
					const headingMatch = /^(#{2,4})\s+(.+)$/.exec(trimmed);
					const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
					const listMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
					let pElement: ReactNode;
					let ttsText = trimmed;
					if (bubble !== null) {
						const dlgStart = rawStart + bubble.dialogueOffsetInLine;
						const dlgEnd = dlgStart + bubble.dialogue.length;
						const isThought = bubble.kind === "thought";
						ttsText = bubble.dialogue;
						pElement = (
							<p
								key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
								className={
									isThought ? "dlg prose-bubble muted" : "dlg prose-bubble"
								}
								data-speaker-hue={speakerHueIndex(bubble.speaker)}
								data-raw-start={dlgStart}
								data-raw-end={dlgEnd}
							>
								<span className="prose-bubble-meta" data-non-prose="true">
									<span className="prose-speaker-seal" aria-hidden="true">
										{speakerInitial(bubble.speaker)}
									</span>
									<strong className="prose-bubble-speaker">
										{bubble.speaker}
									</strong>
									{bubble.mood.length > 0 ? (
										<span className="prose-bubble-mood">{bubble.mood}</span>
									) : null}
								</span>
								<span
									className="prose-bubble-text"
									style={isThought ? { fontStyle: "italic" } : undefined}
									data-raw-start={dlgStart}
									data-raw-end={dlgEnd}
								>
									{isThought ? "（" : "「"}
									{renderInlineProse(
										bubble.dialogue,
										dlgStart,
										ctx.entityMatcher,
										ctx.onEntityClick,
									)}
									{isThought ? "）" : "」"}
								</span>
							</p>
						);
					} else if (headingMatch !== null && headingMatch[2] !== undefined) {
						const offset = headingMatch[0].length - headingMatch[2].length;
						ttsText = headingMatch[2];
						pElement = (
							<h4
								key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
								className="prose-h"
								data-raw-start={rawStart + offset}
								data-raw-end={rawEnd}
							>
								{renderInlineProse(
									headingMatch[2],
									rawStart + offset,
									ctx.entityMatcher,
									ctx.onEntityClick,
								)}
							</h4>
						);
					} else if (quoteMatch !== null && quoteMatch[1] !== undefined) {
						const offset = quoteMatch[0].length - quoteMatch[1].length;
						ttsText = quoteMatch[1];
						pElement = (
							<blockquote
								key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
								className="prose-quote"
							>
								<p data-raw-start={rawStart + offset} data-raw-end={rawEnd}>
									{renderInlineProse(
										quoteMatch[1],
										rawStart + offset,
										ctx.entityMatcher,
										ctx.onEntityClick,
									)}
								</p>
							</blockquote>
						);
					} else if (listMatch !== null && listMatch[1] !== undefined) {
						const offset = listMatch[0].length - listMatch[1].length;
						ttsText = listMatch[1];
						pElement = (
							<p
								key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
								className="prose-li"
								data-raw-start={rawStart + offset}
								data-raw-end={rawEnd}
							>
								{renderInlineProse(
									listMatch[1],
									rawStart + offset,
									ctx.entityMatcher,
									ctx.onEntityClick,
								)}
							</p>
						);
					} else {
						const isDlg = isDialogueLine(trimmed);
						const detectedSpeaker =
							isDlg &&
							ctx.entityMatcher !== undefined &&
							ctx.entityMatcher !== null
								? (matchEntitiesInText(trimmed, ctx.entityMatcher, {
										maxMatches: 3,
									}).find((m) => m.kind === "character")?.entityName ?? null)
								: null;
						pElement = (
							<p
								key={ctx.tts === undefined ? `${key}-${lineIndex}` : undefined}
								className={isDlg ? "dlg" : undefined}
								data-speaker-hue={
									detectedSpeaker !== null
										? speakerHueIndex(detectedSpeaker)
										: undefined
								}
								data-raw-start={rawStart}
								data-raw-end={rawEnd}
							>
								{detectedSpeaker !== null ? (
									<span
										className="prose-speaker-seal"
										data-non-prose="true"
										aria-hidden="true"
									>
										{speakerInitial(detectedSpeaker)}
									</span>
								) : null}
								{renderInlineProse(
									trimmed,
									rawStart,
									ctx.entityMatcher,
									ctx.onEntityClick,
								)}
							</p>
						);
					}
					if (ctx.tts === undefined) {
						out.push(pElement);
					} else {
						const speaker = ctx.tts.speakers?.get(paragraphIndex) ?? null;
						const isActive = ctx.tts.activeParagraph === paragraphIndex;
						const isPaused = isActive && ctx.tts.status === "paused";
						const ttsState = isActive ? (ctx.tts.status ?? "playing") : "idle";
						const speakerLabel =
							speaker !== null ? speaker.speakerName : "旁白";
						const ttsControl = ctx.tts;
						out.push(
							<div
								className="prose-tts-row"
								key={`${key}-${lineIndex}`}
								data-paragraph-index={paragraphIndex}
								data-tts-active={isActive ? "true" : undefined}
								data-tts-state={ttsState}
							>
								{pElement}
								<button
									type="button"
									className="tts-p-btn"
									data-tts-state={ttsState}
									data-speaker={speakerLabel}
									aria-label={
										isPaused
											? `继续朗读第 ${paragraphIndex} 段（${speakerLabel}）`
											: isActive
												? `停止朗读第 ${paragraphIndex} 段（${speakerLabel}）`
												: `朗读第 ${paragraphIndex} 段（${speakerLabel}）`
									}
									aria-pressed={isActive && !isPaused}
									onClick={() =>
										ttsControl.onToggleParagraph(
											paragraphIndex,
											stripRubyForSpeech(ttsText),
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
										{isActive && !isPaused ? (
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
				if (inFence && fenceLines.length > 0) {
					out.push(
						<pre
							key={`${key}-code-tail`}
							className="prose-code"
							data-non-prose="true"
						>
							<code>{fenceLines.join("\n")}</code>
						</pre>,
					);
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
	entityMatcher,
	onEntityClick,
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
	/** 正文实体高亮匹配器（严格展示派生 I8，不修改原文）。 */
	readonly entityMatcher?: CompiledEntityMatcher | null;
	readonly onEntityClick?: ProseEntityClickHandler;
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
		entityMatcher,
		onEntityClick,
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
