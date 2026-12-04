import type { ReactNode } from "react";

export type VisualRunFn = (
	work: () => Promise<unknown>,
	done: string,
) => Promise<boolean>;

export function tagsToText(tags: readonly string[]): string {
	return tags.join("、");
}

export function textToTags(text: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of text.split(/[、,，;；\n]+/)) {
		const tag = item.trim();
		if (tag.length === 0 || seen.has(tag)) continue;
		seen.add(tag);
		result.push(tag);
	}
	return result;
}

export function nowText(): string {
	return new Date().toISOString();
}

export function VisualField({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: label 直接包住调用方传入的输入控件
		<label className="plan-field">
			<span>{label}</span>
			{children}
		</label>
	);
}
