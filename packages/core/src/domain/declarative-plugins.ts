import { satisfies, valid, validRange } from "semver";
import {
	type JsonObject,
	type JsonValue,
	assertJsonValue,
	assertPlainObject,
	isJsonObject,
	rejectUnknownKeys,
} from "../json.js";
import type { BlockContextStrategy, BlockDisplayStrategy } from "./blocks.js";
import type { ContextCondition, ContextTemplate } from "./context.js";
import type { DirectorConfig, DramaticerEventDefinition } from "./director.js";
import type { SandboxBridgeCapability } from "./extensions.js";
import type { LedgerNamespace } from "./ledger-schema.js";
import type { StagePanelPayload } from "./stage-panel.js";

/** 最上层的手工覆盖，不写回任何玩法包文件。 */
export interface PlaypackUserOverrides {
	readonly config: Readonly<Record<string, JsonObject>>;
	readonly switches: Readonly<Record<string, boolean>>;
}

/** 空覆盖；故事没有保存过覆盖、也没有手工覆盖时使用。 */
export const EMPTY_PLAYPACK_USER_OVERRIDES: PlaypackUserOverrides =
	Object.freeze({
		config: Object.freeze({}),
		switches: Object.freeze({}),
	});

const OVERRIDE_KEYS = ["config", "switches"];

/** 解析用户覆盖；省略时返回空覆盖。 */
export function parsePlaypackUserOverrides(
	value: unknown,
	path = "playpackOverrides",
): PlaypackUserOverrides {
	if (value === undefined || value === null) {
		return EMPTY_PLAYPACK_USER_OVERRIDES;
	}
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, OVERRIDE_KEYS, path);
	return {
		config: parsePlaypackConfigPatches(object.config, `${path}.config`),
		switches: parsePlaypackSwitches(object.switches, `${path}.switches`),
	};
}

/** 配置补丁表：插件名到 JSON 对象；输入只读，返回新对象。 */
export function parsePlaypackConfigPatches(
	value: unknown,
	path: string,
): Record<string, JsonObject> {
	if (value === undefined) return {};
	const object = assertPlainObject(value, path);
	const patches: Record<string, JsonObject> = {};
	for (const [pluginName, patch] of Object.entries(object)) {
		if (pluginName.trim().length === 0) {
			throw new Error(`${path} 的键名不能是空字符串`);
		}
		const patchPath = `${path}.${pluginName}`;
		assertJsonValue(patch, patchPath);
		patches[pluginName] = clonePlaypackJsonObject(
			assertPlainObject(patch, patchPath) as JsonObject,
		);
	}
	return patches;
}

/** 开关表：插件名到布尔值。 */
export function parsePlaypackSwitches(
	value: unknown,
	path: string,
): Record<string, boolean> {
	if (value === undefined) return {};
	const object = assertPlainObject(value, path);
	const switches: Record<string, boolean> = {};
	for (const [pluginName, enabled] of Object.entries(object)) {
		if (pluginName.trim().length === 0) {
			throw new Error(`${path} 的键名不能是空字符串`);
		}
		if (typeof enabled !== "boolean") {
			throw new Error(`${path}.${pluginName} 必须是布尔值`);
		}
		switches[pluginName] = enabled;
	}
	return switches;
}

export function clonePlaypackJson(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map((item) => clonePlaypackJson(item));
	if (isJsonObject(value)) return clonePlaypackJsonObject(value);
	return value;
}

export function clonePlaypackJsonObject(value: JsonObject): JsonObject {
	const copy: JsonObject = {};
	for (const [key, child] of Object.entries(value)) {
		copy[key] = clonePlaypackJson(child);
	}
	return copy;
}

/**
 * 版本范围的语法由 semver 定义：精确版本、比较符（`>=`、`<` 等）、
 * `^`、`~`、`*` 以及用空格连接的多段条件。
 */
export function readVersionRange(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${path} 不能是空字符串`);
	}
	if (validRange(trimmed) === null) {
		throw new Error(`${path} 不是合法的版本范围：${trimmed}`);
	}
	return trimmed;
}

/** 已安装版本必须是 semver 三段式；不合法时直接抛错，不按范围猜测。 */
export function assertInstalledVersion(version: string, path: string): void {
	if (valid(version) === null) {
		throw new Error(`${path} 不是合法的版本号：${version}`);
	}
}

/** 判断已安装版本是否满足声明范围；预发布版本按 semver 默认规则排除。 */
export function versionSatisfies(version: string, range: string): boolean {
	return satisfies(version, range);
}

/** 声明式插件的格式标识；卡片打包与独立文件都使用同一个外壳。 */
export const DECLARATIVE_PLUGIN_FORMAT = "dramaticer.plugin";

/**
 * 当前唯一支持的格式版本。同一个版本号覆盖全部类型，类型扩展时整体升版，
 * 解析器遇到不认识的版本直接拒绝，不猜测兼容性。
 */
export const DECLARATIVE_PLUGIN_FORMAT_VERSION = 1;
export const DECLARATIVE_PLUGIN_KINDS = [
	"ledger-schema",
	"plot-beat",
	"context-template",
	"block-renderer",
	"skill",
	"director-config",
	"event-pool",
	"stage-panel",
] as const;
export type DeclarativePluginKind = (typeof DECLARATIVE_PLUGIN_KINDS)[number];
export const SANDBOX_UI_PLUGIN_KINDS = ["floor-renderer"] as const;
export type SandboxUiPluginKind = (typeof SANDBOX_UI_PLUGIN_KINDS)[number];
export const LEDGER_FIELD_TYPES = [
	"string",
	"number",
	"integer",
	"boolean",
	"enum",
	"string-array",
] as const;

export type LedgerFieldType = (typeof LEDGER_FIELD_TYPES)[number];

/** 字段约束只描述值本身；写入仍然经过结算器的 `validateLedgerDiff`。 */
export interface LedgerFieldSchema {
	/** 相对命名空间的路径段，例如 `["境界"]`。 */
	readonly path: readonly string[];
	readonly type: LedgerFieldType;
	/** `enum` 必须提供，其余类型不许出现。 */
	readonly values?: readonly string[];
	/** `number` 与 `integer` 可用。 */
	readonly min?: number;
	readonly max?: number;
	/** `string` 可用，按码点计数。 */
	readonly maxLength?: number;
}

export interface LedgerSchemaPayload {
	readonly namespace: LedgerNamespace;
	readonly fields: readonly LedgerFieldSchema[];
}

export interface PlotBeatPayload {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	readonly preconditions: ContextCondition | null;
}

export interface BlockRendererPayload {
	/** 标签名，例如 `状态栏`。 */
	readonly block: string;
	readonly display: BlockDisplayStrategy;
	readonly context: BlockContextStrategy;
}

/**
 * 楼层渲染器：认领整层，产出在 `sandbox="allow-scripts"` iframe 里显示的
 * HTML 与脚本。模板里的 `{{content}}` 换成转义后的楼层原文（I8）。
 */
export interface FloorRendererPayload {
	/** 渲染器 id；省略时用插件名。 */
	readonly id: string;
	readonly name: string;
	/** 认领的块类型名；与 patterns 至少提供一个。 */
	readonly blockTypes: readonly string[];
	/** 认领的正则源码；不允许带标志。 */
	readonly patterns: readonly string[];
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly allowedStatePrefixes?: readonly string[];
	readonly template: string;
	readonly script?: string;
	readonly style?: string;
}

export const FLOOR_RENDERER_TEXT_LIMIT = 200_000;

export const SKILL_AUDIENCES = ["writer", "auditor", "both"] as const;

export type SkillAudience = (typeof SKILL_AUDIENCES)[number];

export function isSkillAudience(value: unknown): value is SkillAudience {
	return (
		typeof value === "string" &&
		(SKILL_AUDIENCES as readonly string[]).includes(value)
	);
}

export function normalizeSkillAudience(
	audience?: SkillAudience,
): SkillAudience {
	return audience ?? "writer";
}

export interface SkillPayload {
	readonly name: string;
	readonly description: string;
	/** 受众隔离：`writer` 仅给主写手，`auditor` 仅给后台审校/自检工具，`both` 双方各自接收适配部分（写手侧永不接收 `bannedWords`）。 */
	readonly audience?: SkillAudience;
	/** 仅在 `audience` 为 `auditor` 或 `both` 时流入审计路径；0 字节进入主写手提示词（I7）。 */
	readonly bannedWords?: readonly string[];
	/** `SKILL.md` 的正文，按原文保存。 */
	readonly content: string;
}

export interface DirectorConfigPayload {
	/** 相对默认导演配置的覆盖项；未出现的字段沿用默认值。 */
	readonly config: Partial<DirectorConfig>;
}

export interface EventPoolPayload {
	readonly events: readonly DramaticerEventDefinition[];
}

interface DeclarativePluginBase {
	readonly format: typeof DECLARATIVE_PLUGIN_FORMAT;
	readonly formatVersion: typeof DECLARATIVE_PLUGIN_FORMAT_VERSION;
	readonly name: string;
	/** 插件自身版本，形如 `1.2.3` 或 `1.2.3-beta.1`。 */
	readonly version: string;
	readonly title?: string;
	readonly description?: string;
}

export interface LedgerSchemaPlugin extends DeclarativePluginBase {
	readonly kind: "ledger-schema";
	readonly payload: LedgerSchemaPayload;
}

export interface PlotBeatPlugin extends DeclarativePluginBase {
	readonly kind: "plot-beat";
	readonly payload: PlotBeatPayload;
}

export interface ContextTemplatePlugin extends DeclarativePluginBase {
	readonly kind: "context-template";
	readonly payload: ContextTemplate;
}

export interface BlockRendererPlugin extends DeclarativePluginBase {
	readonly kind: "block-renderer";
	readonly payload: BlockRendererPayload;
}

export interface FloorRendererPlugin extends DeclarativePluginBase {
	readonly kind: SandboxUiPluginKind;
	readonly payload: FloorRendererPayload;
}

export interface SkillPlugin extends DeclarativePluginBase {
	readonly kind: "skill";
	readonly payload: SkillPayload;
}

export interface DirectorConfigPlugin extends DeclarativePluginBase {
	readonly kind: "director-config";
	readonly payload: DirectorConfigPayload;
}

export interface EventPoolPlugin extends DeclarativePluginBase {
	readonly kind: "event-pool";
	readonly payload: EventPoolPayload;
}

export interface StagePanelPlugin extends DeclarativePluginBase {
	readonly kind: "stage-panel";
	readonly payload: StagePanelPayload;
}

export type DeclarativePlugin =
	| LedgerSchemaPlugin
	| PlotBeatPlugin
	| ContextTemplatePlugin
	| BlockRendererPlugin
	| FloorRendererPlugin
	| SkillPlugin
	| DirectorConfigPlugin
	| EventPoolPlugin
	| StagePanelPlugin;
export type L1Plugin = Exclude<DeclarativePlugin, FloorRendererPlugin>;
/** 卡片声明的一条例外依赖；`versionRange` 使用 semver 范围语法，导入时按已安装版本匹配。 */
export interface DeclarativeDependency {
	readonly name: string;
	readonly versionRange?: string;
}

export interface DeclarativeRequirements {
	readonly plugins: readonly DeclarativeDependency[];
	readonly playpacks: readonly DeclarativeDependency[];
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function readPluginName(value: unknown, path: string): string {
	const name = readDeclarativeNonEmptyString(value, path);
	if (!NAME_PATTERN.test(name)) {
		throw new Error(
			`${path} 只能包含小写字母、数字、点、下划线与连字符，并以字母或数字开头：${name}`,
		);
	}
	return name;
}

export function readPluginVersion(value: unknown, path: string): string {
	const version = readDeclarativeNonEmptyString(value, path);
	if (!VERSION_PATTERN.test(version)) {
		throw new Error(`${path} 必须是形如 1.2.3 的版本号：${version}`);
	}
	return version;
}

export function readDeclarativeNonEmptyString(
	value: unknown,
	path: string,
): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${path} 不能是空字符串`);
	}
	return trimmed;
}

export function readDeclarativeOptionalNumber(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`${path} 必须是有限数字`);
	}
	return value;
}
