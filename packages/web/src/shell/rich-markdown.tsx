import type { ReactNode } from "react";

const INLINE_MD_RE =
	/`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g;

function renderInlineMarkdown(
	text: string,
	keyPrefix: string,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode {
	const out: ReactNode[] = [];
	let last = 0;
	let seq = 0;
	INLINE_MD_RE.lastIndex = 0;
	for (
		let m = INLINE_MD_RE.exec(text);
		m !== null;
		m = INLINE_MD_RE.exec(text)
	) {
		if (m.index > last) {
			out.push(leaf(text.slice(last, m.index), `${keyPrefix}-p-${seq++}`));
		}
		const k = `${keyPrefix}-m-${seq++}`;
		if (m[1] !== undefined) {
			out.push(
				<code key={k} className="next-md-inline-code">
					{m[1]}
				</code>,
			);
		} else if (m[2] !== undefined || m[3] !== undefined) {
			out.push(<strong key={k}>{leaf(m[2] ?? m[3] ?? "", k)}</strong>);
		} else if (m[4] !== undefined) {
			out.push(<del key={k}>{leaf(m[4], k)}</del>);
		} else if (m[5] !== undefined || m[6] !== undefined) {
			out.push(<em key={k}>{leaf(m[5] ?? m[6] ?? "", k)}</em>);
		} else if (m[7] !== undefined && m[8] !== undefined) {
			out.push(
				<a key={k} href={m[8]} target="_blank" rel="noopener noreferrer">
					{m[7]}
				</a>,
			);
		}
		last = m.index + m[0].length;
	}
	if (last === 0) return leaf(text, `${keyPrefix}-all`);
	if (last < text.length) {
		out.push(leaf(text.slice(last), `${keyPrefix}-tail`));
	}
	return out;
}

function renderMarkdownBlock(
	segment: string,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode {
	const blocks = segment.split(/\n{2,}/);
	if (
		blocks.length === 1 &&
		!/^(#{1,4}\s|>\s|[-*]\s|\d+\.\s|[-*_]{3,}$)/m.test(segment)
	) {
		return renderInlineMarkdown(segment, "s0", leaf);
	}
	return blocks.map((rawBlock, idx) => {
		const trimmed = rawBlock.trim();
		const k = `b-${idx}`;
		if (!trimmed) return null;
		if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
			return <hr key={k} className="next-md-hr" />;
		}
		const heading = /^(#{1,4})\s+([\s\S]+)$/.exec(trimmed);
		if (heading) {
			const lvl = heading[1]?.length ?? 3;
			const body = renderInlineMarkdown(heading[2] ?? "", k, leaf);
			return lvl <= 2 ? (
				<h3 key={k} className="next-md-heading">
					{body}
				</h3>
			) : (
				<h4 key={k} className="next-md-heading">
					{body}
				</h4>
			);
		}
		const lines = rawBlock.split("\n");
		const keyedLines = (() => {
			let off = 0;
			return lines.map((line) => {
				const item = { line, off };
				off += line.length + 1;
				return item;
			});
		})();
		if (lines.every((l) => /^\s*>\s?/.test(l))) {
			return (
				<blockquote key={k} className="next-md-quote">
					{keyedLines.map(({ line, off }) => (
						<p key={`${k}-q-${off}`}>
							{renderInlineMarkdown(
								line.replace(/^\s*>\s?/, ""),
								`${k}-q-${off}`,
								leaf,
							)}
						</p>
					))}
				</blockquote>
			);
		}
		if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
			return (
				<ul key={k} className="next-md-list">
					{keyedLines.map(({ line, off }) => (
						<li key={`${k}-ul-${off}`}>
							{renderInlineMarkdown(
								line.replace(/^\s*[-*]\s+/, ""),
								`${k}-ul-${off}`,
								leaf,
							)}
						</li>
					))}
				</ul>
			);
		}
		if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
			return (
				<ol key={k} className="next-md-list">
					{keyedLines.map(({ line, off }) => (
						<li key={`${k}-ol-${off}`}>
							{renderInlineMarkdown(
								line.replace(/^\s*\d+\.\s+/, ""),
								`${k}-ol-${off}`,
								leaf,
							)}
						</li>
					))}
				</ol>
			);
		}
		return <p key={k}>{renderInlineMarkdown(rawBlock, k, leaf)}</p>;
	});
}

/** 轻量级零依赖安全 Markdown 渲染（React 元素直出，零 innerHTML，保留外层原文区间）。 */
export function renderMarkdownText(
	text: string,
	leaf: (t: string, kp: string) => ReactNode,
): ReactNode {
	if (!text.includes("```")) return renderMarkdownBlock(text, leaf);
	const parts: ReactNode[] = [];
	const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
	let last = 0;
	let seq = 0;
	for (let m = fenceRe.exec(text); m !== null; m = fenceRe.exec(text)) {
		if (m.index > last) {
			parts.push(
				<span key={`t-${seq++}`}>
					{renderMarkdownBlock(text.slice(last, m.index), leaf)}
				</span>,
			);
		}
		parts.push(
			<pre
				key={`c-${seq++}`}
				className="next-md-code"
				data-lang={m[1] || undefined}
			>
				<code>{m[2]}</code>
			</pre>,
		);
		last = m.index + m[0].length;
	}
	if (last < text.length) {
		parts.push(
			<span key={`t-${seq++}`}>
				{renderMarkdownBlock(text.slice(last), leaf)}
			</span>,
		);
	}
	return parts;
}
