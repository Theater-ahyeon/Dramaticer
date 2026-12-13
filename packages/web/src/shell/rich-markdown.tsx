import { Marked, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode, memo, useEffect, useState } from "react";
import {
	isSafeHref,
	loadHljsForLanguage,
	sanitizeHtmlFragment,
	splitStreamingMarkdownBlocks,
	stabilizeStreamingBlock,
} from "./prose-sanitize";

export {
	sanitizeHtmlFragment,
	splitStreamingMarkdownBlocks,
	stabilizeStreamingBlock,
};

const markedEngine = new Marked({ gfm: true, breaks: true });

const HighlightedCodeBlock = memo(function HighlightedCodeBlock({
	code,
	lang,
	rawStart,
	rawEnd,
}: {
	readonly code: string;
	readonly lang?: string;
	readonly rawStart: number;
	readonly rawEnd: number;
}) {
	const [hl, setHl] = useState<{
		readonly html: string;
		readonly language: string;
	} | null>(null);

	useEffect(() => {
		if (!lang) {
			setHl(null);
			return;
		}
		let cancelled = false;
		const run = async () => {
			try {
				const loaded = await loadHljsForLanguage(lang);
				if (cancelled || loaded === null) return;
				const res = loaded.hljs.highlight(code, {
					language: loaded.language,
					ignoreIllegals: true,
				});
				if (!cancelled) {
					setHl({
						html: sanitizeHtmlFragment(res.value),
						language: loaded.language,
					});
				}
			} catch {
				if (!cancelled) setHl(null);
			}
		};
		void run();
		return () => {
			cancelled = true;
		};
	}, [code, lang]);

	return (
		<pre
			className="next-md-code"
			data-lang={lang || undefined}
			data-raw-start={rawStart}
			data-raw-end={rawEnd}
		>
			{hl !== null ? (
				<code
					className={`hljs language-${hl.language}`}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: 经 DOMPurify/严格净化后的 highlight.js 词法 span
					dangerouslySetInnerHTML={{ __html: hl.html }}
				/>
			) : (
				<code>{code}</code>
			)}
		</pre>
	);
});

function hasInlineHtmlToken(tokens: readonly Token[] | undefined): boolean {
	if (!tokens) return false;
	for (const tok of tokens) {
		if (tok.type === "html") return true;
		if (
			"tokens" in tok &&
			Array.isArray(tok.tokens) &&
			hasInlineHtmlToken(tok.tokens)
		) {
			return true;
		}
		if (tok.type === "list") {
			if (
				(tok as Tokens.List).items.some((it) => hasInlineHtmlToken(it.tokens))
			) {
				return true;
			}
		}
		if (tok.type === "table") {
			const tb = tok as Tokens.Table;
			if (
				tb.header.some((c) => hasInlineHtmlToken(c.tokens)) ||
				tb.rows.some((r) => r.some((c) => hasInlineHtmlToken(c.tokens)))
			) {
				return true;
			}
		}
	}
	return false;
}

function renderSanitizedHtmlBlock(
	rawMarkdown: string,
	key: string,
	rawStart: number,
	rawEnd: number,
): ReactNode {
	const safeHtml = sanitizeHtmlFragment(
		String(markedEngine.parse(rawMarkdown, { async: false })),
	);
	if (!safeHtml.trim()) return null;
	return (
		<div
			key={key}
			className="next-md-html"
			data-raw-start={rawStart}
			data-raw-end={rawEnd}
			// biome-ignore lint/security/noDangerouslySetInnerHtml: 经 sanitizeHtmlFragment（DOMPurify + 禁 script/iframe/style/on*）净化
			dangerouslySetInnerHTML={{ __html: safeHtml }}
		/>
	);
}

function renderInlineTokens(
	tokens: readonly Token[] | undefined,
	keyPrefix: string,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode {
	if (!tokens || tokens.length === 0) return null;
	return tokens.map((token, idx) => {
		const k = `${keyPrefix}-i-${idx}`;
		switch (token.type) {
			case "text": {
				const t = token as Tokens.Text;
				return t.tokens && t.tokens.length > 0 ? (
					<Fragment key={k}>{renderInlineTokens(t.tokens, k, leaf)}</Fragment>
				) : (
					<Fragment key={k}>{leaf(t.text, k)}</Fragment>
				);
			}
			case "escape":
				return (
					<Fragment key={k}>{leaf((token as Tokens.Escape).text, k)}</Fragment>
				);
			case "br":
				return <br key={k} />;
			case "codespan":
				return (
					<code key={k} className="next-md-inline-code">
						{(token as Tokens.Codespan).text}
					</code>
				);
			case "strong":
				return (
					<strong key={k}>
						{renderInlineTokens((token as Tokens.Strong).tokens, k, leaf)}
					</strong>
				);
			case "em":
				return (
					<em key={k}>
						{renderInlineTokens((token as Tokens.Em).tokens, k, leaf)}
					</em>
				);
			case "del":
				return (
					<del key={k}>
						{renderInlineTokens((token as Tokens.Del).tokens, k, leaf)}
					</del>
				);
			case "link": {
				const lnk = token as Tokens.Link;
				const body =
					renderInlineTokens(lnk.tokens, k, leaf) ?? leaf(lnk.text, k);
				return isSafeHref(lnk.href) ? (
					<a
						key={k}
						href={lnk.href}
						title={lnk.title ?? undefined}
						target="_blank"
						rel="noopener noreferrer"
					>
						{body}
					</a>
				) : (
					<span key={k}>{body}</span>
				);
			}
			case "image": {
				const img = token as Tokens.Image;
				return isSafeHref(img.href) ? (
					<img
						key={k}
						src={img.href}
						alt={img.text}
						title={img.title ?? undefined}
						loading="lazy"
					/>
				) : null;
			}
			case "html": {
				const safe = sanitizeHtmlFragment((token as Tokens.HTML).raw);
				return safe ? (
					<span
						key={k}
						// biome-ignore lint/security/noDangerouslySetInnerHtml: 经 sanitizeHtmlFragment 净化
						dangerouslySetInnerHTML={{ __html: safe }}
					/>
				) : null;
			}
			default:
				return "text" in token && typeof token.text === "string" ? (
					<span key={k}>{leaf(token.text, k)}</span>
				) : null;
		}
	});
}

function renderBlockToken(
	token: Token,
	key: string,
	rawStart: number,
	rawEnd: number,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode {
	switch (token.type) {
		case "space":
		case "def":
			return null;
		case "hr":
			return (
				<hr
					key={key}
					className="next-md-hr"
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				/>
			);
		case "code": {
			const c = token as Tokens.Code;
			return (
				<HighlightedCodeBlock
					key={key}
					code={c.text}
					lang={c.lang}
					rawStart={rawStart}
					rawEnd={rawEnd}
				/>
			);
		}
		case "heading": {
			const h = token as Tokens.Heading;
			if (hasInlineHtmlToken(h.tokens)) {
				return renderSanitizedHtmlBlock(h.raw, key, rawStart, rawEnd);
			}
			const body = renderInlineTokens(h.tokens, key, leaf);
			const Tag = h.depth <= 2 ? "h3" : "h4";
			return (
				<Tag
					key={key}
					className="next-md-heading"
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				>
					{body}
				</Tag>
			);
		}
		case "paragraph": {
			const p = token as Tokens.Paragraph;
			if (hasInlineHtmlToken(p.tokens)) {
				return renderSanitizedHtmlBlock(p.raw, key, rawStart, rawEnd);
			}
			return (
				<p key={key} data-raw-start={rawStart} data-raw-end={rawEnd}>
					{renderInlineTokens(p.tokens, key, leaf)}
				</p>
			);
		}
		case "blockquote": {
			const q = token as Tokens.Blockquote;
			if (hasInlineHtmlToken(q.tokens)) {
				return renderSanitizedHtmlBlock(q.raw, key, rawStart, rawEnd);
			}
			return (
				<blockquote
					key={key}
					className="next-md-quote"
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				>
					{renderTokenList(q.tokens, q.text, rawStart, key, leaf)}
				</blockquote>
			);
		}
		case "list": {
			const l = token as Tokens.List;
			if (hasInlineHtmlToken([l])) {
				return renderSanitizedHtmlBlock(l.raw, key, rawStart, rawEnd);
			}
			let itemOff = 0;
			const items = l.items.map((item) => {
				const itemKey = `${key}-li-${itemOff}`;
				itemOff += item.raw.length + 1;
				return (
					<li key={itemKey}>
						{item.task ? (
							<input
								type="checkbox"
								checked={item.checked === true}
								readOnly
								disabled
							/>
						) : null}
						{renderInlineTokens(item.tokens, itemKey, leaf)}
					</li>
				);
			});
			return l.ordered ? (
				<ol
					key={key}
					className="next-md-list"
					start={typeof l.start === "number" ? l.start : undefined}
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				>
					{items}
				</ol>
			) : (
				<ul
					key={key}
					className="next-md-list"
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				>
					{items}
				</ul>
			);
		}
		case "table": {
			const tb = token as Tokens.Table;
			if (hasInlineHtmlToken([tb])) {
				return renderSanitizedHtmlBlock(tb.raw, key, rawStart, rawEnd);
			}
			const cellStyle = (cIdx: number) =>
				tb.align[cIdx] ? { textAlign: tb.align[cIdx] ?? undefined } : undefined;
			let thSeq = 0;
			const headCells = tb.header.map((cell) => {
				const col = thSeq++;
				const cellKey = `${key}-th-${col}-${cell.text.slice(0, 12)}`;
				return (
					<th key={cellKey} style={cellStyle(col)}>
						{renderInlineTokens(cell.tokens, cellKey, leaf)}
					</th>
				);
			});
			let rowSeq = 0;
			const bodyRows = tb.rows.map((row) => {
				const rNum = rowSeq++;
				const rowKey = `${key}-tr-${rNum}`;
				let tdSeq = 0;
				return (
					<tr key={rowKey}>
						{row.map((cell) => {
							const col = tdSeq++;
							const cellKey = `${rowKey}-td-${col}-${cell.text.slice(0, 12)}`;
							return (
								<td key={cellKey} style={cellStyle(col)}>
									{renderInlineTokens(cell.tokens, cellKey, leaf)}
								</td>
							);
						})}
					</tr>
				);
			});
			return (
				<div
					key={key}
					className="next-md-table-wrap"
					data-raw-start={rawStart}
					data-raw-end={rawEnd}
				>
					<table className="next-md-table">
						<thead>
							<tr>{headCells}</tr>
						</thead>
						<tbody>{bodyRows}</tbody>
					</table>
				</div>
			);
		}
		case "html":
			return renderSanitizedHtmlBlock(token.raw, key, rawStart, rawEnd);
		default: {
			const fallback =
				"text" in token && typeof token.text === "string"
					? token.text
					: token.raw;
			return (
				<p key={key} data-raw-start={rawStart} data-raw-end={rawEnd}>
					{leaf(fallback, key)}
				</p>
			);
		}
	}
}

const isOpenDetails = (t: Token) =>
	t.type === "html" &&
	/<details\b/i.test(t.raw) &&
	!/<\/details\s*>/i.test(t.raw);
const isCloseDetails = (t: Token) =>
	t.type === "html" && /<\/details\s*>/i.test(t.raw);

function renderTokenList(
	tokens: readonly Token[],
	source: string,
	baseOffset: number,
	keyPrefix: string,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode[] {
	const out: ReactNode[] = [];
	let cursor = 0;
	for (let i = 0; i < tokens.length; i += 1) {
		const token = tokens[i];
		if (!token) continue;
		const start = cursor;
		let len = token.raw.length;
		if (isOpenDetails(token)) {
			let endIdx = i;
			let depth = 1;
			for (let j = i + 1; j < tokens.length; j += 1) {
				const next = tokens[j];
				if (!next) continue;
				len += next.raw.length;
				endIdx = j;
				if (isOpenDetails(next)) depth += 1;
				if (isCloseDetails(next) && --depth <= 0) break;
			}
			out.push(
				renderSanitizedHtmlBlock(
					source.slice(start, start + len),
					`${keyPrefix}-details-${i}`,
					baseOffset + start,
					baseOffset + start + len,
				),
			);
			cursor += len;
			i = endIdx;
			continue;
		}
		const rendered = renderBlockToken(
			token,
			`${keyPrefix}-b-${i}`,
			baseOffset + start,
			baseOffset + start + len,
			leaf,
		);
		if (rendered !== null) out.push(rendered);
		cursor += len;
	}
	return out;
}

/**
 * 标准富文本 Markdown 渲染引擎（`marked` GFM + `DOMPurify` 净化 + 按需 `highlight.js` 代码高亮）：
 * 支持 GFM 表格、`<details>/<summary>`、安全内联 HTML（禁 `script`/`iframe`/`style` 与 `on*` 事件）、单换行，并保留划选偏移映射。
 */
export function renderMarkdownText(
	text: string,
	leaf: (t: string, kp: string) => ReactNode,
	options?: {
		readonly baseOffset?: number;
		readonly wrapSingleParagraph?: boolean;
	},
): ReactNode {
	if (!text) return null;
	const tokens = markedEngine.lexer(text);
	if (
		!options?.wrapSingleParagraph &&
		tokens.length === 1 &&
		tokens[0]?.type === "paragraph" &&
		!hasInlineHtmlToken((tokens[0] as Tokens.Paragraph).tokens)
	) {
		const p = tokens[0] as Tokens.Paragraph;
		if (p.tokens.length === 1 && p.tokens[0]?.type === "text") {
			return leaf(p.text, "s0-all");
		}
		return renderInlineTokens(p.tokens, "s0", leaf);
	}
	return renderTokenList(tokens, text, options?.baseOffset ?? 0, "md", leaf);
}
