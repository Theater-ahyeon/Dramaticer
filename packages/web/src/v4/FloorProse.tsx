import type { ImageWorkflowRecord } from "@dramaticer/core";
import type { DisplayedContent, NodeImage } from "@dramaticer/protocol";
import { blockViewKind, optionLinesOf, plainTextOf } from "../chat/blocks";
import { BlockContent } from "../components/chat/BlockContent";
import { FloorImage } from "./FloorImages";
import { isDialogueLine } from "./prose";

interface ParagraphCursor {
	count: number;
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
	cursor,
}: {
	readonly items: readonly DisplayedContent[];
	readonly nodeId: string | null;
	/** 功能页关掉「状态面板」时不显示状态栏块。 */
	readonly hideStatus?: boolean;
	readonly images?: readonly NodeImage[];
	readonly workflows?: readonly ImageWorkflowRecord[];
	readonly onImagesChanged?: () => void;
	/** 递归渲染内部块时共享同一份段落计数。 */
	readonly cursor?: ParagraphCursor;
}) {
	const root = cursor === undefined;
	const position = cursor ?? { count: 0 };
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

	return (
		<>
			{root ? (grouped.get(0) ?? []).map((image) => renderImage(image)) : null}
			{items.map((item, index) => {
				const key = `${index}`;
				if (item.kind === "text") {
					return item.text
						.split(/\n+/)
						.map((line) => line.trim())
						.filter((line) => line.length > 0)
						.flatMap((line, lineIndex) => {
							position.count += 1;
							return [
								<p
									// biome-ignore lint/suspicious/noArrayIndexKey: 段落没有稳定的 id
									key={`${key}-${lineIndex}`}
									className={isDialogueLine(line) ? "dlg" : undefined}
								>
									{line}
								</p>,
								...(grouped.get(position.count) ?? []).map((image) =>
									renderImage(image),
								),
							];
						});
				}
				const kind = blockViewKind(item);
				// 行动选项放到输入台上，不在正文里重复。
				if (kind === "options" || kind === "hidden") return null;
				if (kind === "status" && hideStatus) return null;
				if (kind === "status") {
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
					return (
						<ul className="statusline" key={key} aria-label="状态">
							{pairs.map((pair, pairIndex) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: 状态行没有稳定的 id
								<li key={pairIndex}>
									{pair.k === "" ? null : <span>{pair.k}</span>}
									{pair.v}
								</li>
							))}
						</ul>
					);
				}
				if (kind === "thinking") {
					return (
						<details key={key}>
							<summary>思考</summary>
							{plainTextOf(item.content)}
						</details>
					);
				}
				if (kind === "narration" || kind === "raw") {
					return (
						<Prose
							key={key}
							items={item.content}
							nodeId={nodeId}
							hideStatus={hideStatus}
							images={images}
							workflows={workflows}
							onImagesChanged={onImagesChanged}
							cursor={position}
						/>
					);
				}
				return (
					<BlockContent
						key={key}
						items={[item]}
						nodeId={nodeId}
						onChooseOption={() => {}}
					/>
				);
			})}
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
