import { strToU8, zipSync } from "fflate";
import { type JsonValue, isJsonObject } from "../json.js";
import { assertSafeArchiveEntryPath } from "./backup.js";
import type { RawSqlRow } from "./story-pack-snapshot.js";
import type { StoryStore } from "./story-store.js";

/** `.dramaticer-template` 固定导出元信息。 */
export const STORY_TEMPLATE_FORMAT = "dramaticer-template" as const;
export const STORY_TEMPLATE_VERSION = 1 as const;

const DETERMINISTIC_ZIP_MTIME = new Date("2026-01-01T00:00:00.000Z");

/** 仅允许进入可分享模板的 `story_kv` 键前缀（严格排除私有运行态/重试/预算/密钥状态）。 */
const ALLOWED_TEMPLATE_KV_PREFIXES = [
	"panel.",
	"panels.",
	"stage.panel",
	"writing.",
	"direction.plot_beats",
	"world.template",
] as const;

/** I2 敏感信息与本机路径脱敏规则（守牢 I2：模板包 0 私有路径/密钥/私有目录残留）。 */
const REDACTION_RULES: readonly (readonly [RegExp, string])[] = [
	// Windows 盘符路径（例如 C:\Users\alice\.env、E:\agentcoding\...）
	[/[A-Za-z]:[\\/][^\s"'`,;)\]}]+/g, "<path>"],
	// UNC 路径
	[/\\\\[^\s"'`,;)\]}]+/g, "<unc-path>"],
	// Unix 常见宿主机绝对路径
	[
		/(^|[\s"'`(=:])\/(?:Users|home|root|var|tmp|opt|etc|private|Volumes)\/[^\s"'`,;)\]}]+/g,
		"$1<path>",
	],
	// 仓库私有目录 eval-private/ 与 data/（含相对与裸路径）
	[
		/(^|[\s"'`(=:])(?:\.{0,2}[\\/])?eval-private(?:[\\/][^\s"'`,;)\]}]+)?/gi,
		"$1<redacted-private>",
	],
	[
		/(^|[\s"'`(=:])(?:\.{0,2}[\\/])?data[\\/][^\s"'`,;)\]}]+/gi,
		"$1<redacted-private>",
	],
	// .env 文件名与变体（如 .env、.env.local）
	[
		/(^|[\s"'`(=:])(?:[^\s"'`,;)\]}]*[\\/])?\.env(?:\.[A-Za-z0-9._-]+)?(?=$|[\s"'`,;)\]}])/gi,
		"$1<redacted-env>",
	],
	// Bearer 凭证
	[/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1<redacted>"],
	// 常见 API 密钥前缀
	[
		/\b(?:sk-[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g,
		"<redacted>",
	],
	// URL 查询参数中的凭证
	[
		/([?&](?:key|api_key|apikey|token|secret|password|auth)=)[^&\s"'`]+/gi,
		"$1<redacted>",
	],
	// 环境变量赋值形式（OPENAI_API_KEY=...）
	[
		/\b([A-Z][A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)[^\s"'`,;)\]}]+/g,
		"$1<redacted>",
	],
];

/** I2 毒药扫描规则：导出结果若命中任意一条即视为泄漏。 */
const POISON_SCAN_PATTERNS: readonly {
	readonly label: string;
	readonly re: RegExp;
}[] = [
	{ label: "eval-private", re: /eval-private/i },
	{ label: "sk-key", re: /\bsk-[A-Za-z0-9_-]{6,}\b/ },
	{ label: "google-api-key", re: /\bAIza[A-Za-z0-9_-]{10,}\b/ },
	{ label: "github-pat", re: /\bgh[po]_[A-Za-z0-9]{10,}\b/ },
	{
		label: "dotenv-file",
		re: /(?:^|[\s"'`(=:\\/])\.env(?:\.[A-Za-z0-9._-]+)?(?=$|[\s"'`,;)\]}])/i,
	},
	{ label: "windows-abs-path", re: /[A-Za-z]:[\\/][^\s"'`,;)\]}]+/ },
	{ label: "unix-home-path", re: /\/(?:Users|home|root)\/[^\s"'`,;)\]}]+/ },
	{
		label: "private-data-dir",
		re: /(?:^|[\s"'`(=:])(?:\.{0,2}[\\/])?data[\\/][^\s"'`,;)\]}]+/i,
	},
];

/** 清洗字符串中的 API 密钥、.env、私有目录与宿主机绝对路径（I2）。 */
export function redactTemplateSecrets(input: string): string {
	let out = input;
	for (const [pattern, replacement] of REDACTION_RULES) {
		out = out.replace(pattern, replacement);
	}
	return out;
}

/** 扫描任意序列化文本是否残留 I2 禁止暴露的毒药模式。 */
export function scanTemplateForI2Poison(serialized: string): readonly string[] {
	const hits: string[] = [];
	for (const { label, re } of POISON_SCAN_PATTERNS) {
		if (re.test(serialized)) {
			hits.push(label);
		}
	}
	return hits;
}

function sanitizeJsonDeep(value: unknown): JsonValue {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") return redactTemplateSecrets(value);
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	if (typeof value === "boolean") return value;
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeJsonDeep(item));
	}
	if (isJsonObject(value)) {
		const out: Record<string, JsonValue> = {};
		for (const key of Object.keys(value).sort()) {
			out[key] = sanitizeJsonDeep(value[key]);
		}
		return out;
	}
	return redactTemplateSecrets(String(value));
}

function sanitizeRow(row: RawSqlRow): Record<string, JsonValue> {
	const out: Record<string, JsonValue> = {};
	for (const key of Object.keys(row).sort()) {
		out[key] = sanitizeJsonDeep(row[key]);
	}
	return out;
}

function isAllowedTemplateKvKey(key: string): boolean {
	return ALLOWED_TEMPLATE_KV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function extractSafeOpeningText(
	nodes: readonly RawSqlRow[],
	includeOpening: boolean,
): string | null {
	if (!includeOpening || nodes.length === 0) return null;
	// 仅保留根开场楼层（parent_id === null 且 role === 'assistant'）；任何后续玩家/助手对话一律剔除。
	const rootOpening = nodes.find(
		(node) => node.parent_id === null && node.role === "assistant",
	);
	if (!rootOpening || typeof rootOpening.raw !== "string") return null;
	const redacted = redactTemplateSecrets(rootOpening.raw).trim();
	return redacted.length > 0 ? redacted : null;
}

function sanitizeSettingsRow(
	row: RawSqlRow | null,
): Record<string, JsonValue> | null {
	if (row === null) return null;
	const allowKeys = [
		"card_name",
		"character_prompt",
		"persona",
		"budget_tokens",
		"structured_output",
		"temperature",
		"max_tokens",
		"reasoning",
		"viewpoint",
		"director_config",
		"history_block_policy",
		"turn_mode",
		"world_model",
		"director_organization",
		"context_layout",
		"feature_tier",
		"feature_switches",
		"excluded_lore_patterns",
	] as const;
	const out: Record<string, JsonValue> = {};
	for (const key of allowKeys) {
		if (Object.hasOwn(row, key)) {
			out[key] = sanitizeJsonDeep(row[key]);
		}
	}
	return out;
}

export interface StoryTemplatePayload {
	readonly format: typeof STORY_TEMPLATE_FORMAT;
	readonly version: typeof STORY_TEMPLATE_VERSION;
	readonly schemaVersion: number;
	readonly exportedAt: string;
	readonly story: {
		readonly title: string;
		readonly opening: string | null;
	};
	readonly settings: Record<string, JsonValue> | null;
	readonly characterProfiles: readonly Record<string, JsonValue>[];
	readonly storyCastMembers: readonly Record<string, JsonValue>[];
	readonly loreEntries: readonly Record<string, JsonValue>[];
	readonly loreLibraries: readonly Record<string, JsonValue>[];
	readonly loreLibraryLinks: readonly Record<string, JsonValue>[];
	readonly worldAxioms: readonly Record<string, JsonValue>[];
	readonly storyRules: readonly Record<string, JsonValue>[];
	readonly blueprintBaselines: readonly Record<string, JsonValue>[];
	readonly storyArcs: readonly Record<string, JsonValue>[];
	readonly storySequences: readonly Record<string, JsonValue>[];
	readonly storyBeats: readonly Record<string, JsonValue>[];
	readonly textTransforms: readonly Record<string, JsonValue>[];
	readonly panels: Readonly<Record<string, JsonValue>>;
	readonly openingPacks: readonly Record<string, JsonValue>[];
	readonly openingCandidates: readonly Record<string, JsonValue>[];
}

export interface ExportStoryTemplateOptions {
	/** 是否保留第 0 楼根开场白与开局包（默认 true；后续私人对话楼层始终完全剔除）。 */
	readonly includeOpening?: boolean;
	readonly exportedAt?: string;
}

export interface ExportStoryTemplateOutput {
	readonly fileName: string;
	readonly zipFileName: string;
	readonly template: StoryTemplatePayload;
	readonly json: string;
	readonly zipBytes: Uint8Array;
}

function buildSafeFileStem(title: string, storyId: string): string {
	const cleaned = redactTemplateSecrets(title)
		.replace(/[\\/:*?"<>|[\]#^]/g, "_")
		.replace(/\s+/g, "-")
		.replace(/^\.+|\.+$/g, "")
		.slice(0, 64);
	if (cleaned.length > 0) return cleaned;
	return storyId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "story";
}

/**
 * 导出 `.dramaticer-template` 故事模板包：
 * - 严格剥离所有私人聊天楼层、记忆事件、台账 diff、Trace、场记与玩家修改记录；
 * - 递归脱敏所有 API 密钥、`.env`、`eval-private/`、`data/` 与宿主机绝对路径（I2）；
 * - 内置 I2 毒药自检并生成确定性 JSON 与 ZIP 产物。
 */
export function exportStoryTemplate(
	store: StoryStore,
	storyId: string,
	options: ExportStoryTemplateOptions = {},
): ExportStoryTemplateOutput {
	const snapshot = store.readStoryPackSnapshot(storyId);
	const includeOpening = options.includeOpening !== false;
	const exportedAt = options.exportedAt ?? "2026-01-01T00:00:00.000Z";

	const panels: Record<string, JsonValue> = {};
	for (const kv of snapshot.storyKv) {
		const key = typeof kv.key === "string" ? kv.key : "";
		if (!isAllowedTemplateKvKey(key)) continue;
		const rawVal = typeof kv.value === "string" ? kv.value : "";
		try {
			const parsed: unknown = JSON.parse(rawVal);
			panels[key] = sanitizeJsonDeep(parsed);
		} catch {
			panels[key] = redactTemplateSecrets(rawVal);
		}
	}

	const template: StoryTemplatePayload = {
		format: STORY_TEMPLATE_FORMAT,
		version: STORY_TEMPLATE_VERSION,
		schemaVersion: snapshot.schemaVersion,
		exportedAt,
		story: {
			title: redactTemplateSecrets(snapshot.story.title),
			opening: extractSafeOpeningText(snapshot.nodes, includeOpening),
		},
		settings: sanitizeSettingsRow(snapshot.storySettings),
		characterProfiles: (snapshot.characterProfiles ?? []).map(sanitizeRow),
		storyCastMembers: (snapshot.storyCastMembers ?? []).map(sanitizeRow),
		loreEntries: snapshot.loreEntries.map(sanitizeRow),
		loreLibraries: (snapshot.loreLibraries ?? []).map(sanitizeRow),
		loreLibraryLinks: (snapshot.loreLibraryLinks ?? []).map(sanitizeRow),
		worldAxioms: snapshot.worldAxioms.map(sanitizeRow),
		storyRules: snapshot.storyRules.map(sanitizeRow),
		blueprintBaselines: snapshot.blueprintBaselines.map(sanitizeRow),
		storyArcs: (snapshot.storyArcs ?? []).map(sanitizeRow),
		storySequences: (snapshot.storySequences ?? []).map(sanitizeRow),
		storyBeats: (snapshot.storyBeats ?? []).map(sanitizeRow),
		textTransforms: (snapshot.textTransforms ?? []).map(sanitizeRow),
		panels,
		openingPacks: includeOpening ? snapshot.openingPacks.map(sanitizeRow) : [],
		openingCandidates: includeOpening
			? snapshot.openingCandidates.map(sanitizeRow)
			: [],
	};

	const json = `${JSON.stringify(template, null, 2)}\n`;
	const poisonHits = scanTemplateForI2Poison(json);
	if (poisonHits.length > 0) {
		throw new Error(
			`I2 模板脱敏自检失败，仍存在敏感特征：${poisonHits.join(", ")}`,
		);
	}

	const manifestJson = `${JSON.stringify(
		{
			format: STORY_TEMPLATE_FORMAT,
			version: STORY_TEMPLATE_VERSION,
			schemaVersion: snapshot.schemaVersion,
			exportedAt,
			includesPrivateHistory: false,
			includesOpening: includeOpening,
		},
		null,
		2,
	)}\n`;

	const zipBytes = zipSync(
		{
			[assertSafeArchiveEntryPath("manifest.json")]: [
				strToU8(manifestJson),
				{ mtime: DETERMINISTIC_ZIP_MTIME },
			],
			[assertSafeArchiveEntryPath("template.json")]: [
				strToU8(json),
				{ mtime: DETERMINISTIC_ZIP_MTIME },
			],
		},
		{ level: 6 },
	);

	const stem = buildSafeFileStem(snapshot.story.title, storyId);
	return {
		fileName: `${stem}.dramaticer-template.json`,
		zipFileName: `${stem}.dramaticer-template.zip`,
		template,
		json,
		zipBytes,
	};
}
