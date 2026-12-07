import {
	PRESET_SAMPLING_SPECS,
	type PresetPromptEntry,
	type PresetSamplingKey,
	parsePresetForEditor,
} from "./preset-editor-model";
import { type TextDiffResult, computeTextDiff } from "./text-diff";

export interface PresetParamDiffItem {
	readonly key: PresetSamplingKey;
	readonly label: string;
	readonly leftValue: number | null;
	readonly rightValue: number | null;
	readonly changed: boolean;
}

export interface PresetPromptDiffItem {
	readonly matchKey: string;
	readonly kind: "added" | "removed" | "modified" | "unchanged";
	readonly name: string;
	readonly leftRole: string | null;
	readonly rightRole: string | null;
	readonly leftEnabled: boolean | null;
	readonly rightEnabled: boolean | null;
	readonly leftContent: string;
	readonly rightContent: string;
	readonly enabledChanged: boolean;
	readonly roleChanged: boolean;
	readonly nameChanged: boolean;
	readonly contentChanged: boolean;
	readonly contentDiff: TextDiffResult | null;
}

export interface PresetDiffResult {
	readonly paramDiffs: readonly PresetParamDiffItem[];
	readonly promptDiffs: readonly PresetPromptDiffItem[];
	readonly fallbackJsonDiff: TextDiffResult | null;
	readonly stats: {
		readonly changedParams: number;
		readonly addedPrompts: number;
		readonly removedPrompts: number;
		readonly modifiedPrompts: number;
		readonly unchangedPrompts: number;
	};
	readonly hasAnyDiff: boolean;
}

function buildMatchKeys(
	entries: readonly PresetPromptEntry[],
): readonly { readonly key: string; readonly entry: PresetPromptEntry }[] {
	const counts = new Map<string, number>();
	return entries.map((entry) => {
		const base =
			entry.identifier !== null
				? `id:${entry.identifier}`
				: `name:${entry.name.trim().toLowerCase()}`;
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		return { key: seen === 0 ? base : `${base}#${seen + 1}`, entry };
	});
}

function prettyJsonForDiff(rawJson: string): string {
	try {
		return JSON.stringify(JSON.parse(rawJson), null, 2);
	} catch {
		return rawJson;
	}
}

/** 对比两套预设的采样参数差异与提示词条目增删改（复用 text-diff.ts 字/行级差异）。 */
export function diffPresets(
	leftRawJson: string,
	rightRawJson: string,
): PresetDiffResult {
	const leftParsed = parsePresetForEditor(leftRawJson);
	const rightParsed = parsePresetForEditor(rightRawJson);
	const leftModel = leftParsed.ok ? leftParsed.model : null;
	const rightModel = rightParsed.ok ? rightParsed.model : null;

	const paramDiffs: PresetParamDiffItem[] = PRESET_SAMPLING_SPECS.map(
		(spec) => {
			const leftValue = leftModel?.sampling[spec.key] ?? null;
			const rightValue = rightModel?.sampling[spec.key] ?? null;
			return {
				key: spec.key,
				label: spec.label,
				leftValue,
				rightValue,
				changed: leftValue !== rightValue,
			};
		},
	);

	const leftKeyed = buildMatchKeys(leftModel?.prompts ?? []);
	const rightKeyed = buildMatchKeys(rightModel?.prompts ?? []);
	const rightMap = new Map(rightKeyed.map((item) => [item.key, item.entry]));
	const matchedRight = new Set<string>();
	const promptDiffs: PresetPromptDiffItem[] = [];

	for (const { key, entry: leftEntry } of leftKeyed) {
		const rightEntry = rightMap.get(key);
		if (rightEntry === undefined) {
			promptDiffs.push({
				matchKey: key,
				kind: "removed",
				name: leftEntry.name,
				leftRole: leftEntry.role,
				rightRole: null,
				leftEnabled: leftEntry.enabled,
				rightEnabled: null,
				leftContent: leftEntry.content,
				rightContent: "",
				enabledChanged: false,
				roleChanged: false,
				nameChanged: false,
				contentChanged: true,
				contentDiff: null,
			});
			continue;
		}
		matchedRight.add(key);
		const enabledChanged = leftEntry.enabled !== rightEntry.enabled;
		const roleChanged = leftEntry.role !== rightEntry.role;
		const nameChanged = leftEntry.name !== rightEntry.name;
		const contentChanged = leftEntry.content !== rightEntry.content;
		const modified =
			enabledChanged || roleChanged || nameChanged || contentChanged;
		promptDiffs.push({
			matchKey: key,
			kind: modified ? "modified" : "unchanged",
			name: rightEntry.name,
			leftRole: leftEntry.role,
			rightRole: rightEntry.role,
			leftEnabled: leftEntry.enabled,
			rightEnabled: rightEntry.enabled,
			leftContent: leftEntry.content,
			rightContent: rightEntry.content,
			enabledChanged,
			roleChanged,
			nameChanged,
			contentChanged,
			contentDiff: contentChanged
				? computeTextDiff(leftEntry.content, rightEntry.content, {
						collapseUnchanged: true,
						contextLines: 1,
					})
				: null,
		});
	}

	for (const { key, entry: rightEntry } of rightKeyed) {
		if (matchedRight.has(key)) continue;
		promptDiffs.push({
			matchKey: key,
			kind: "added",
			name: rightEntry.name,
			leftRole: null,
			rightRole: rightEntry.role,
			leftEnabled: null,
			rightEnabled: rightEntry.enabled,
			leftContent: "",
			rightContent: rightEntry.content,
			enabledChanged: false,
			roleChanged: false,
			nameChanged: false,
			contentChanged: true,
			contentDiff: null,
		});
	}

	const changedParams = paramDiffs.filter((item) => item.changed).length;
	let addedPrompts = 0;
	let removedPrompts = 0;
	let modifiedPrompts = 0;
	let unchangedPrompts = 0;
	for (const item of promptDiffs) {
		if (item.kind === "added") addedPrompts += 1;
		else if (item.kind === "removed") removedPrompts += 1;
		else if (item.kind === "modified") modifiedPrompts += 1;
		else unchangedPrompts += 1;
	}

	const fallbackJsonDiff =
		leftKeyed.length === 0 && rightKeyed.length === 0
			? computeTextDiff(
					prettyJsonForDiff(leftRawJson),
					prettyJsonForDiff(rightRawJson),
					{ collapseUnchanged: true, contextLines: 2 },
				)
			: null;

	return {
		paramDiffs,
		promptDiffs,
		fallbackJsonDiff,
		stats: {
			changedParams,
			addedPrompts,
			removedPrompts,
			modifiedPrompts,
			unchangedPrompts,
		},
		hasAnyDiff:
			changedParams > 0 ||
			addedPrompts > 0 ||
			removedPrompts > 0 ||
			modifiedPrompts > 0 ||
			fallbackJsonDiff?.hasChanges === true,
	};
}
