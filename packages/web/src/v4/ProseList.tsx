import type { ReactNode } from "react";
import {
	type MarkdownListLine,
	type SourceLine,
	parseListLine,
} from "./prose-markdown";

interface ListItem {
	readonly line: MarkdownListLine;
	readonly children: readonly ListItem[];
}

function buildListItems(
	lines: readonly SourceLine[],
	start: number,
	indent: number,
): { readonly items: readonly ListItem[]; readonly end: number } {
	const items: ListItem[] = [];
	let index = start;
	while (index < lines.length) {
		const source = lines[index];
		if (source === undefined) break;
		const line = parseListLine(source);
		if (line === null || line.indent < indent) break;
		if (line.indent > indent) {
			const parent = items[items.length - 1];
			if (parent === undefined) break;
			const nested = buildListItems(lines, index, line.indent);
			items[items.length - 1] = { ...parent, children: nested.items };
			index = nested.end;
			continue;
		}
		items.push({ line, children: [] });
		index += 1;
	}
	return { items, end: index };
}

export function listBlockEnd(
	lines: readonly SourceLine[],
	start: number,
): number {
	return buildListItems(lines, start, 0).end;
}

export function ProseList({
	lines,
	start,
	renderItem,
	keyPrefix,
}: {
	readonly lines: readonly SourceLine[];
	readonly start: number;
	readonly renderItem: (
		text: string,
		rawStart: number,
		key: string,
	) => ReactNode;
	readonly keyPrefix: string;
}) {
	const root = buildListItems(lines, start, 0);
	if (root.items.length === 0) return null;
	const renderItems = (
		items: readonly ListItem[],
		depth: number,
	): ReactNode[] =>
		items.map((item, index) => {
			return (
				<li
					key={`${keyPrefix}-${depth}-${item.line.start}`}
					value={item.line.number ?? undefined}
				>
					{renderItem(
						item.line.text,
						item.line.start,
						`${keyPrefix}-${depth}-${index}`,
					)}
					{item.children.length > 0
						? renderGroups(item.children, depth + 1)
						: null}
				</li>
			);
		});
	const renderGroups = (
		items: readonly ListItem[],
		depth: number,
	): ReactNode[] => {
		const groups: ReactNode[] = [];
		let index = 0;
		while (index < items.length) {
			const first = items[index];
			if (first === undefined) break;
			let end = index + 1;
			while (items[end]?.line.ordered === first.line.ordered) end += 1;
			const ListTag = first.line.ordered ? "ol" : "ul";
			groups.push(
				<ListTag
					className="prose-list"
					start={first.line.number ?? undefined}
					key={`${keyPrefix}-group-${depth}-${index}`}
				>
					{renderItems(items.slice(index, end), depth)}
				</ListTag>,
			);
			index = end;
		}
		return groups;
	};
	return <>{renderGroups(root.items, 0)}</>;
}
