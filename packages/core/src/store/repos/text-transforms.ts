import { randomUUID } from "node:crypto";
import {
	type NewTextTransformInput,
	type TextTransformRecord,
	type UpdateTextTransformInput,
	assertAssetExt,
	assertAssetInteger,
	assertAssetName,
} from "../../domain/assets.js";
import {
	AssetRepo,
	parseJsonObject,
	parseStringArray,
	serializeAssetJson,
} from "./assets-shared.js";
import { assertNonEmptyString } from "./shared.js";

interface TextTransformRow {
	id: string;
	name: string;
	find_regex: string;
	replace_string: string;
	trim_strings_json: string;
	placement_json: string;
	disabled: number;
	display_only: number;
	prompt_only: number;
	min_depth: number | null;
	max_depth: number | null;
	macro_mode: number;
	sort_order: number;
	ext_json: string;
	updated_at: string;
}

function rowToTextTransform(row: TextTransformRow): TextTransformRecord {
	return {
		id: row.id,
		name: row.name,
		findRegex: row.find_regex,
		replaceString: row.replace_string,
		trimStrings: parseStringArray(row.trim_strings_json, "修剪字符串"),
		placement: parseStringArray(row.placement_json, "应用位置"),
		disabled: row.disabled === 1,
		displayOnly: row.display_only === 1,
		promptOnly: row.prompt_only === 1,
		minDepth: row.min_depth,
		maxDepth: row.max_depth,
		macroMode: row.macro_mode,
		sortOrder: row.sort_order,
		ext: parseJsonObject(row.ext_json, "文本变换扩展"),
		updatedAt: row.updated_at,
	};
}

function depth(value: number | null | undefined, label: string): number | null {
	return value === null || value === undefined
		? null
		: assertAssetInteger(value, label);
}

export class TextTransformsRepo extends AssetRepo {
	listTextTransforms(): TextTransformRecord[] {
		return (
			this.db
				.prepare(
					"SELECT * FROM text_transforms WHERE deleted_at IS NULL ORDER BY sort_order ASC, updated_at DESC",
				)
				.all() as TextTransformRow[]
		).map(rowToTextTransform);
	}

	getTextTransform(id: string): TextTransformRecord | null {
		assertNonEmptyString(id, "文本变换 id");
		const row = this.db
			.prepare(
				"SELECT * FROM text_transforms WHERE id = ? AND deleted_at IS NULL",
			)
			.get(id) as TextTransformRow | undefined;
		return row ? rowToTextTransform(row) : null;
	}

	createTextTransform(input: NewTextTransformInput): TextTransformRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "文本变换 id");
		const values = this.validate(input);
		this.requireUniqueId(this.db, "text_transforms", id);
		this.db
			.prepare(`INSERT INTO text_transforms (id, name, find_regex, replace_string, trim_strings_json,
			placement_json, disabled, display_only, prompt_only, min_depth, max_depth, macro_mode, sort_order, ext_json, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.run(
				id,
				values.name,
				values.findRegex,
				values.replaceString,
				serializeAssetJson(values.trimStrings),
				serializeAssetJson(values.placement),
				values.disabled ? 1 : 0,
				values.displayOnly ? 1 : 0,
				values.promptOnly ? 1 : 0,
				values.minDepth,
				values.maxDepth,
				values.macroMode,
				values.sortOrder,
				serializeAssetJson(values.ext),
				new Date().toISOString(),
			);
		const saved = this.getTextTransform(id);
		if (!saved) throw new Error(`文本变换写入后读取失败：${id}`);
		return saved;
	}

	updateTextTransform(
		id: string,
		patch: UpdateTextTransformInput,
	): TextTransformRecord {
		const existing = this.getTextTransform(id);
		if (!existing) throw new Error(`文本变换不存在：${id}`);
		const values = this.validate({
			name: patch.name === undefined ? existing.name : patch.name,
			findRegex:
				patch.findRegex === undefined ? existing.findRegex : patch.findRegex,
			replaceString:
				patch.replaceString === undefined
					? existing.replaceString
					: patch.replaceString,
			trimStrings:
				patch.trimStrings === undefined
					? existing.trimStrings
					: patch.trimStrings,
			placement:
				patch.placement === undefined ? existing.placement : patch.placement,
			disabled:
				patch.disabled === undefined ? existing.disabled : patch.disabled,
			displayOnly:
				patch.displayOnly === undefined
					? existing.displayOnly
					: patch.displayOnly,
			promptOnly:
				patch.promptOnly === undefined ? existing.promptOnly : patch.promptOnly,
			minDepth:
				patch.minDepth === undefined ? existing.minDepth : patch.minDepth,
			maxDepth:
				patch.maxDepth === undefined ? existing.maxDepth : patch.maxDepth,
			macroMode:
				patch.macroMode === undefined ? existing.macroMode : patch.macroMode,
			sortOrder:
				patch.sortOrder === undefined ? existing.sortOrder : patch.sortOrder,
			ext: patch.ext === undefined ? existing.ext : patch.ext,
		});
		this.db
			.prepare(`UPDATE text_transforms SET name = ?, find_regex = ?, replace_string = ?,
			trim_strings_json = ?, placement_json = ?, disabled = ?, display_only = ?, prompt_only = ?,
			min_depth = ?, max_depth = ?, macro_mode = ?, sort_order = ?, ext_json = ?, updated_at = ? WHERE id = ?`)
			.run(
				values.name,
				values.findRegex,
				values.replaceString,
				serializeAssetJson(values.trimStrings),
				serializeAssetJson(values.placement),
				values.disabled ? 1 : 0,
				values.displayOnly ? 1 : 0,
				values.promptOnly ? 1 : 0,
				values.minDepth,
				values.maxDepth,
				values.macroMode,
				values.sortOrder,
				serializeAssetJson(values.ext),
				new Date().toISOString(),
				id,
			);
		const saved = this.getTextTransform(id);
		if (!saved) throw new Error(`文本变换更新后读取失败：${id}`);
		return saved;
	}

	deleteTextTransform(id: string): boolean {
		assertNonEmptyString(id, "文本变换 id");
		return (
			this.db
				.prepare(
					"UPDATE text_transforms SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), id).changes > 0
		);
	}

	private validate(input: NewTextTransformInput | UpdateTextTransformInput): {
		name: string;
		findRegex: string;
		replaceString: string;
		trimStrings: readonly string[];
		placement: readonly string[];
		disabled: boolean;
		displayOnly: boolean;
		promptOnly: boolean;
		minDepth: number | null;
		maxDepth: number | null;
		macroMode: number;
		sortOrder: number;
		ext: Readonly<Record<string, unknown>>;
	} {
		if (
			input.name === undefined ||
			input.findRegex === undefined ||
			input.replaceString === undefined
		) {
			throw new Error("文本变换名称、匹配表达式与替换内容不能为空");
		}
		try {
			new RegExp(input.findRegex);
		} catch (error) {
			throw new Error(`匹配表达式无效：${String(error)}`);
		}
		const trimStrings = input.trimStrings ?? [];
		const placement = input.placement ?? [];
		if (
			!Array.isArray(trimStrings) ||
			trimStrings.some((item) => typeof item !== "string")
		)
			throw new Error("修剪字符串必须是字符串数组");
		if (
			!Array.isArray(placement) ||
			placement.some((item) => typeof item !== "string")
		)
			throw new Error("应用位置必须是字符串数组");
		for (const key of ["disabled", "displayOnly", "promptOnly"] as const) {
			if (input[key] !== undefined && typeof input[key] !== "boolean")
				throw new Error(`${key} 必须是布尔值`);
		}
		const minDepth = depth(input.minDepth, "最小深度");
		const maxDepth = depth(input.maxDepth, "最大深度");
		if (minDepth !== null && maxDepth !== null && minDepth > maxDepth)
			throw new Error("最小深度不能超过最大深度");
		return {
			name: assertAssetName(input.name, "文本变换名称"),
			findRegex: input.findRegex,
			replaceString: input.replaceString,
			trimStrings: [...trimStrings],
			placement: [...placement],
			disabled: input.disabled ?? false,
			displayOnly: input.displayOnly ?? false,
			promptOnly: input.promptOnly ?? false,
			minDepth,
			maxDepth,
			macroMode: assertAssetInteger(input.macroMode ?? 0, "宏模式"),
			sortOrder:
				input.sortOrder === undefined
					? 0
					: assertAssetInteger(
							input.sortOrder,
							"排序",
							Number.MIN_SAFE_INTEGER,
						),
			ext: assertAssetExt(input.ext ?? {}),
		};
	}
}
