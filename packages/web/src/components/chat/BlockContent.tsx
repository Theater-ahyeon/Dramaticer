import type { DisplayedBlock, DisplayedContent } from "@dramaticer/protocol";
import { type ReactNode, Suspense, lazy } from "react";
import {
	blockViewKind,
	contentRawLength,
	imageSourceOf,
	optionLinesOf,
	plainTextOf,
} from "../../lib/blocks";

const SandboxBlock = lazy(() =>
	import("./SandboxBlock").then((m) => ({ default: m.SandboxBlock })),
);

export interface BlockContentProps {
	readonly items: readonly DisplayedContent[];
	/** 选项所属的助手楼层；流式生成时还不知道楼层 id，传 null 时选项只显示不可点。 */
	readonly nodeId: string | null;
	readonly onChooseOption: (nodeId: string, text: string) => void;
	/** 可选：该项列表在楼层原文 `raw` 中的起始字符下标。 */
	readonly rawOffset?: number;
	/** 可选：自定义纯文本片段渲染（用于轻量 Markdown 与实体标记），不影响原始字符区间计算。 */
	readonly renderText?: (text: string) => ReactNode;
}

/** 递归渲染块；层内嵌套的块（例如旁白里的备忘）走同一条路径。 */
export function BlockContent({
	items,
	nodeId,
	onChooseOption,
	rawOffset,
	renderText,
}: BlockContentProps) {
	let cursor = rawOffset;
	return (
		<>
			{items.map((item, index) => {
				const key = `${index}:${item.kind === "block" ? item.name : "text"}`;
				if (item.kind === "text") {
					const start = cursor;
					const end =
						cursor === undefined ? undefined : cursor + item.text.length;
					if (cursor !== undefined) cursor += item.text.length;
					return (
						<span
							className="text-segment"
							key={key}
							data-raw-start={start}
							data-raw-end={end}
						>
							{renderText ? renderText(item.text) : item.text}
						</span>
					);
				}
				const blockStart = cursor;
				if (cursor !== undefined) cursor += contentRawLength(item);
				return (
					<BlockView
						block={item}
						key={key}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
						rawOffset={blockStart}
						renderText={renderText}
					/>
				);
			})}
		</>
	);
}

function BlockView({
	block,
	nodeId,
	onChooseOption,
	rawOffset,
	renderText,
}: {
	readonly block: DisplayedBlock;
	readonly nodeId: string | null;
	readonly onChooseOption: (nodeId: string, text: string) => void;
	readonly rawOffset?: number;
	readonly renderText?: (text: string) => ReactNode;
}) {
	const kind = blockViewKind(block);
	if (kind === "hidden") return null;
	const innerOffset =
		rawOffset === undefined ? undefined : rawOffset + block.name.length + 2;
	switch (kind) {
		case "thinking":
			return (
				<details className="block block-thinking" data-non-prose="true">
					<summary>思考</summary>
					<div className="block-body">{plainTextOf(block.content)}</div>
				</details>
			);
		case "analysis":
			return (
				<details className="block block-analysis" data-non-prose="true">
					<summary>分析</summary>
					<div className="block-body">
						<BlockContent
							items={block.content}
							nodeId={nodeId}
							onChooseOption={onChooseOption}
							renderText={renderText}
						/>
					</div>
				</details>
			);
		case "background":
			return (
				<details className="block block-background" data-non-prose="true">
					<summary>幕后世界动态</summary>
					<div className="block-body">{plainTextOf(block.content)}</div>
				</details>
			);
		case "options": {
			const lines = optionLinesOf(block);
			return (
				<div className="block block-options" data-non-prose="true">
					{lines.map((line, index) =>
						nodeId === null ? (
							<span className="option-line" key={`${index}:${line}`}>
								{line}
							</span>
						) : (
							<button
								className="option-line"
								key={`${index}:${line}`}
								type="button"
								onClick={() => onChooseOption(nodeId, line)}
							>
								{line}
							</button>
						),
					)}
				</div>
			);
		}
		case "header":
			return (
				<h3 className="block block-header">
					<BlockContent
						items={block.content}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
						rawOffset={innerOffset}
						renderText={renderText}
					/>
				</h3>
			);
		case "whisper":
			return (
				<div className="block block-whisper">
					<BlockContent
						items={block.content}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
						rawOffset={innerOffset}
						renderText={renderText}
					/>
				</div>
			);
		case "narration":
			return (
				<div className="block block-narration">
					<BlockContent
						items={block.content}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
						rawOffset={innerOffset}
						renderText={renderText}
					/>
				</div>
			);
		case "memo":
			return (
				<div className="block block-memo">
					<BlockContent
						items={block.content}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
						rawOffset={innerOffset}
						renderText={renderText}
					/>
				</div>
			);
		case "status":
			return (
				<div className="block block-status" data-non-prose="true">
					<BlockContent
						items={block.content}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
					/>
				</div>
			);
		case "html": {
			if (block.display?.kind !== "html") {
				return <RawBlock block={block} />;
			}
			const imageSource =
				block.name === "图片" ? imageSourceOf(block.raw) : null;
			if (block.name === "图片" && imageSource === null) {
				return <RawBlock block={block} />;
			}
			return (
				<Suspense fallback={null}>
					<SandboxBlock
						blockName={block.name}
						template={block.display.template}
						content={block.raw}
						imageSource={imageSource}
						nodeId={nodeId}
						onChooseOption={onChooseOption}
					/>
				</Suspense>
			);
		}
		case "raw":
			return <RawBlock block={block} />;
	}
}

function RawBlock({ block }: { readonly block: DisplayedBlock }) {
	return (
		<pre className="block block-raw" data-non-prose="true">
			{`<${block.name}>`}
			{block.raw}
			{block.complete ? `</${block.name}>` : ""}
		</pre>
	);
}
