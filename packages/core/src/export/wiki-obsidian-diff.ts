import { editState } from "../edits/index.js";
import { type JsonValue, isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";

export interface ObsidianWikiDiffPageInput {
	readonly path?: string;
	readonly entityName?: string;
	readonly content: string;
}

export interface ObsidianWikiFieldDiff {
	readonly path: readonly string[];
	readonly previousValue: JsonValue | null;
	readonly nextValue: JsonValue;
	readonly locked: true;
	readonly editId: number | null;
}

export interface ApplyObsidianWikiDiffOptions {
	readonly nodeId?: string | null;
	readonly dryRun?: boolean;
}

export interface ApplyObsidianWikiDiffResult {
	readonly storyId: string;
	readonly anchorNodeId: string;
	readonly parsedFieldsCount: number;
	readonly appliedCount: number;
	readonly skippedUnchangedCount: number;
	readonly diffs: readonly ObsidianWikiFieldDiff[];
}

const ENTITY_NAMESPACE_BY_TYPE: Readonly<Record<string, string>> = {
	character: "characters",
	人物: "characters",
	location: "locations",
	地点: "locations",
	item: "items",
	物品: "items",
	faction: "factions",
	势力: "factions",
	world: "world",
	世界: "world",
	lore: "facts",
	设定: "facts",
};

const FIELD_KEY_ALIASES: Readonly<Record<string, string>> = {
	位置: "location",
	所在地点: "location",
	地点: "location",
	状态: "status",
	当前状态: "status",
	情绪: "mood",
	心情: "mood",
	衣着: "outfit",
	穿着: "outfit",
	服装: "outfit",
	目标: "goal",
	动机: "goal",
	体力: "health",
	健康: "health",
	概览: "summary",
	简介: "summary",
	公开档案: "publicProfile",
	深层设定: "deepProfile",
	习惯特征: "habits",
	时间: "time",
	当前时间: "time",
	天气: "weather",
	身份: "identity",
	称呼: "title",
	备注: "note",
};

/** 剥离 Obsidian 双向链接语法与导出时附带的溯源角标，提取干净的事实值。 */
function cleanMarkdownFactValue(raw: string): string {
	let text = raw.trim();
	// [[目标页|显示名]] -> 显示名；[[目标页]] -> 目标页
	text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
	text = text.replace(/\[\[([^\]]+)\]\]/g, "$1");
	// 去除导出时追加的溯源徽章后缀，例如「（第 3 楼 · 后台结算 · 已锁定）」
	text = text.replace(
		/（(?:[^）]*(?:第\s*\d+\s*楼|手动修改|后台结算|正文记录|已锁定|置信\s*\d+%))[^）]*）\s*$/,
		"",
	);
	return text.trim();
}

function parseScalarValue(raw: string): JsonValue {
	const cleaned = cleanMarkdownFactValue(raw);
	if (cleaned === "true") return true;
	if (cleaned === "false") return false;
	if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
		const num = Number(cleaned);
		if (Number.isFinite(num)) return num;
	}
	return cleaned;
}

interface ParsedFrontmatter {
	readonly fields: Record<string, string>;
	readonly body: string;
}

function parseSimpleYamlFrontmatter(markdown: string): ParsedFrontmatter {
	const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	if (!normalized.startsWith("---\n")) {
		return { fields: {}, body: normalized };
	}
	const endIdx = normalized.indexOf("\n---", 4);
	if (endIdx < 0) {
		return { fields: {}, body: normalized };
	}
	const yamlBlock = normalized.slice(4, endIdx);
	const body = normalized.slice(endIdx + 4).replace(/^\n+/, "");
	const fields: Record<string, string> = {};
	for (const line of yamlBlock.split("\n")) {
		const m = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
		if (!m) continue;
		const key = m[1];
		const rawVal = m[2]?.trim() ?? "";
		if (!key || rawVal.length === 0 || rawVal.startsWith("[")) continue;
		if (
			(rawVal.startsWith('"') && rawVal.endsWith('"')) ||
			(rawVal.startsWith("'") && rawVal.endsWith("'"))
		) {
			try {
				const unquoted: unknown = JSON.parse(
					rawVal.startsWith("'")
						? `"${rawVal.slice(1, -1).replace(/"/g, '\\"')}"`
						: rawVal,
				);
				if (typeof unquoted === "string") {
					fields[key] = unquoted;
					continue;
				}
			} catch {
				// 按原样去引号处理。
			}
			fields[key] = rawVal.slice(1, -1);
		} else {
			fields[key] = rawVal;
		}
	}
	return { fields, body };
}

function resolveNamespace(
	frontmatter: Readonly<Record<string, string>>,
	pagePath: string | undefined,
): string {
	const rawType = (
		frontmatter.ledger_namespace ??
		frontmatter.type ??
		frontmatter.category ??
		""
	)
		.trim()
		.toLowerCase();
	if (rawType.length > 0 && Object.hasOwn(ENTITY_NAMESPACE_BY_TYPE, rawType)) {
		return ENTITY_NAMESPACE_BY_TYPE[rawType] as string;
	}
	if (pagePath) {
		const firstFolder = pagePath.split(/[\\/]/)[0]?.trim() ?? "";
		if (
			firstFolder.length > 0 &&
			Object.hasOwn(ENTITY_NAMESPACE_BY_TYPE, firstFolder)
		) {
			return ENTITY_NAMESPACE_BY_TYPE[firstFolder] as string;
		}
	}
	return "characters";
}

function resolveEntityName(
	frontmatter: Readonly<Record<string, string>>,
	body: string,
	page: ObsidianWikiDiffPageInput,
): string | null {
	if (page.entityName && page.entityName.trim().length > 0) {
		return page.entityName.trim();
	}
	if (frontmatter.title && frontmatter.title.trim().length > 0) {
		return frontmatter.title.trim();
	}
	const heading = /^#\s+(.+)$/m.exec(body);
	if (heading?.[1] && heading[1].trim().length > 0) {
		return heading[1].trim();
	}
	if (page.path) {
		const base = page.path.split(/[\\/]/).pop()?.replace(/\.md$/i, "").trim();
		if (base && base.length > 0) return base;
	}
	return null;
}

interface ExtractedField {
	readonly path: readonly string[];
	readonly value: JsonValue;
}

function extractStructuredFieldsFromPage(
	page: ObsidianWikiDiffPageInput,
): ExtractedField[] {
	const { fields: fm, body } = parseSimpleYamlFrontmatter(page.content);
	const namespace = resolveNamespace(fm, page.path);
	const entityName = resolveEntityName(fm, body, page);
	const extracted: ExtractedField[] = [];
	const seenPaths = new Set<string>();

	const pushField = (path: readonly string[], value: JsonValue): void => {
		const cleanPath = path
			.map((seg) => seg.trim())
			.filter((seg) => seg.length > 0);
		if (cleanPath.length === 0) return;
		const key = JSON.stringify(cleanPath);
		if (seenPaths.has(key)) return;
		seenPaths.add(key);
		extracted.push({ path: cleanPath, value });
	};

	for (const rawLine of body.split("\n")) {
		const line = rawLine.trim();
		if (!line.startsWith("-") && !line.startsWith("*")) continue;
		const content = line.replace(/^[-*]\s+/, "");

		// 1. 显式路径格式：- `characters.林晚.location`: 茶馆 或 - `world.weather`: 暴雨
		const codePathMatch = /^`([^`]+)`\s*[:：]\s*(.+)$/.exec(content);
		if (codePathMatch?.[1] && codePathMatch[2]) {
			const segments = codePathMatch[1]
				.split(".")
				.map((s) => s.trim())
				.filter((s) => s.length > 0);
			if (segments.length >= 2) {
				pushField(segments, parseScalarValue(codePathMatch[2]));
				continue;
			}
		}

		// 2. 粗体字段格式：- **位置**：白鹿港码头 / - **status**: injured
		const boldMatch = /^\*\*([^*]+)\*\*\s*[:：]\s*(.+)$/.exec(content);
		if (boldMatch?.[1] && boldMatch[2]) {
			const rawKey = boldMatch[1].trim();
			const rawVal = boldMatch[2].trim();
			if (rawKey.includes(".")) {
				const segments = rawKey
					.split(".")
					.map((s) => s.trim())
					.filter(Boolean);
				if (segments.length >= 2) {
					pushField(segments, parseScalarValue(rawVal));
					continue;
				}
			}
			const mappedKey = FIELD_KEY_ALIASES[rawKey] ?? rawKey;
			if (namespace === "world") {
				pushField(["world", mappedKey], parseScalarValue(rawVal));
			} else if (entityName !== null) {
				pushField([namespace, entityName, mappedKey], parseScalarValue(rawVal));
			}
			continue;
		}

		// 3. 普通键值条目：- 位置：白鹿港码头 / - location: Harbor（排除含双链箭头的普通关系句）
		if (content.includes("→") || content.includes("—")) continue;
		const plainMatch = /^([^\s:：]{1,24})\s*[:：]\s*(.+)$/.exec(content);
		if (plainMatch?.[1] && plainMatch[2]) {
			const rawKey = plainMatch[1].trim();
			const rawVal = plainMatch[2].trim();
			const mappedKey = FIELD_KEY_ALIASES[rawKey] ?? rawKey;
			if (rawKey.includes(".")) {
				const segments = rawKey
					.split(".")
					.map((s) => s.trim())
					.filter(Boolean);
				if (segments.length >= 2) {
					pushField(segments, parseScalarValue(rawVal));
					continue;
				}
			}
			if (namespace === "world") {
				pushField(["world", mappedKey], parseScalarValue(rawVal));
			} else if (entityName !== null) {
				pushField([namespace, entityName, mappedKey], parseScalarValue(rawVal));
			}
		}
	}

	return extracted;
}

function readStateAtPath(
	state: Record<string, JsonValue>,
	path: readonly string[],
): JsonValue | null {
	let cursor: JsonValue = state;
	for (const seg of path) {
		if (!isJsonObject(cursor) || !Object.hasOwn(cursor, seg)) {
			return null;
		}
		cursor = cursor[seg] as JsonValue;
	}
	return cursor ?? null;
}

/**
 * 解析经玩家在 Obsidian 中编辑过的 Markdown 百科页，与当前台账逐字段 diff，
 * 并严格经 `editState` 写入台账且自动加锁（`locked: true`，严守 I12）。
 */
export function applyObsidianWikiDiff(
	store: StoryStore,
	storyId: string,
	pages: readonly ObsidianWikiDiffPageInput[],
	options: ApplyObsidianWikiDiffOptions = {},
): ApplyObsidianWikiDiffResult {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const anchorNodeId = options.nodeId ?? store.getHead(storyId)?.id ?? null;
	if (anchorNodeId === null) {
		throw new Error("故事还没有楼层，无法应用百科差异修改");
	}
	const node = store.getNode(anchorNodeId);
	if (node === null || node.storyId !== storyId) {
		throw new Error(`楼层节点不存在或不属于当前故事：${anchorNodeId}`);
	}

	const allFields: ExtractedField[] = [];
	const dedup = new Map<string, ExtractedField>();
	for (const page of pages) {
		for (const field of extractStructuredFieldsFromPage(page)) {
			dedup.set(JSON.stringify(field.path), field);
		}
	}
	allFields.push(...dedup.values());

	const snapshot = store.getStateSnapshot(anchorNodeId).state;
	const diffs: ObsidianWikiFieldDiff[] = [];
	let skippedUnchangedCount = 0;

	for (const field of allFields) {
		const previousValue = readStateAtPath(snapshot, field.path);
		if (JSON.stringify(previousValue) === JSON.stringify(field.value)) {
			skippedUnchangedCount += 1;
			continue;
		}
		if (options.dryRun === true) {
			diffs.push({
				path: field.path,
				previousValue,
				nextValue: field.value,
				locked: true,
				editId: null,
			});
			continue;
		}
		// 严守 I12：通过 editState 走统一台账校验网关，并自动标记 locked: true。
		const savedEdit = editState(
			store,
			storyId,
			anchorNodeId,
			field.path,
			field.value,
		);
		diffs.push({
			path: field.path,
			previousValue,
			nextValue: field.value,
			locked: true,
			editId: savedEdit.id,
		});
	}

	return {
		storyId,
		anchorNodeId,
		parsedFieldsCount: allFields.length,
		appliedCount: options.dryRun === true ? 0 : diffs.length,
		skippedUnchangedCount,
		diffs,
	};
}
