import type { JsonValue } from "../json.js";

/**
 * 玩家可以直接修改的对象种类。每一种的 `target` 是对象在自己那一类里的键：
 * 状态是路径的 JSON，其余是对象 id。
 */
export const PLAYER_EDIT_KINDS = [
	"state",
	"secret",
	"wiki",
	"summary",
	"pref",
	"lore",
	"line",
	"scene",
	"note",
	"outline",
	"writing",
	"card",
] as const;

export type PlayerEditKind = (typeof PLAYER_EDIT_KINDS)[number];

/** 写入者：玩家、恢复原样、后台交还，或被锁定挡下的后台写入（只留痕，不生效）。 */
export type PlayerEditSource = "player" | "restore" | "ai" | "rejected";

/**
 * 一次修改。修改只追加：当前值是当前路径上最后一条生效的修改，
 * 历史就是这张表，回滚是再追加一条内容相同的修改。
 */
export interface PlayerEdit {
	readonly id: number;
	/** 跨设备同步用的稳定标识；新记录由存储层生成。 */
	readonly syncUid?: string;
	readonly storyId: string;
	/** 修改从哪一楼起生效；null 表示对整个故事生效。 */
	readonly nodeId: string | null;
	readonly kind: PlayerEditKind;
	readonly target: string;
	/** 修改后的内容；null 表示回到原样（没有覆盖）。 */
	readonly value: JsonValue | null;
	readonly locked: boolean;
	/** 删除是停用：对象还在，只是不再使用。 */
	readonly disabled: boolean;
	readonly source: PlayerEditSource;
	readonly note: string | null;
	readonly createdAt: string;
}

export interface NewPlayerEdit {
	/** 恢复已有记录时可显式提供；普通写入由存储层生成。 */
	readonly syncUid?: string;
	readonly storyId: string;
	readonly nodeId?: string | null;
	readonly kind: PlayerEditKind;
	readonly target: string;
	readonly value?: JsonValue | null;
	readonly locked?: boolean;
	readonly disabled?: boolean;
	readonly source?: PlayerEditSource;
	readonly note?: string | null;
}

const PLAYER_EDIT_KIND_SET: ReadonlySet<string> = new Set(PLAYER_EDIT_KINDS);

export function isPlayerEditKind(value: unknown): value is PlayerEditKind {
	return typeof value === "string" && PLAYER_EDIT_KIND_SET.has(value);
}

/** 校验台账状态路径：必须是非空字符串组成的非空数组。 */
export function assertLedgerPath(
	value: unknown,
	label = "状态路径",
): asserts value is readonly string[] {
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		value.some((segment) => typeof segment !== "string" || segment.length === 0)
	) {
		throw new Error(`${label} 必须是非空字符串组成的非空数组`);
	}
}

/** 把状态路径编码为 player_edits.target 使用的规范 JSON 串。 */
export function stateTargetOfPath(path: readonly string[]): string {
	assertLedgerPath(path, "状态路径");
	return JSON.stringify(path);
}

/** 解析 player_edits.target 中的状态路径；格式非法时返回 null。 */
export function parseStateTargetPath(target: string): readonly string[] | null {
	try {
		const parsed: unknown = JSON.parse(target);
		if (
			!Array.isArray(parsed) ||
			parsed.length === 0 ||
			parsed.some(
				(segment) => typeof segment !== "string" || segment.length === 0,
			)
		) {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

/**
 * 判断 prefix 是否为 target 的路径前缀（包含完全相等，以及 prefix 覆盖 target 所在子树）。
 * 例如 ["character", "林雪"] 是 ["character", "林雪", "outfit"] 的前缀，
 * 而 ["character", "林雪", "outfit"] 不是 ["character", "林雪", "injuries"] 的前缀。
 */
export function isPathPrefix(
	prefix: readonly string[],
	target: readonly string[],
): boolean {
	if (prefix.length === 0 || prefix.length > target.length) return false;
	for (let i = 0; i < prefix.length; i += 1) {
		if (prefix[i] !== target[i]) return false;
	}
	return true;
}

/**
 * 命中祖先路径玩家锁时返回匹配的前缀路径，未命中返回 null。
 * 同时拦住父级锁（锁 ["character", "林雪"] 挡住其下任意叶字段）与反向覆盖
 * （锁 ["character", "林雪", "outfit"] 时，整对象覆写 ["character", "林雪"] 同样被拦）。
 */
export function findLockingPrefix(
	path: readonly string[],
	lockedPaths: readonly (readonly string[])[],
): readonly string[] | null {
	for (const locked of lockedPaths) {
		if (isPathPrefix(locked, path) || isPathPrefix(path, locked)) {
			return locked;
		}
	}
	return null;
}

/**
 * 领域中性的插件写域前缀检查（§2.2）。
 * allowedPrefixes 缺省表示无额外写域限制；每一项可为顶层命名空间（如 "mvu"）
 * 或点分隔前缀（如 "mvu.stats"）。
 */
export function isPathAllowedByPrefixes(
	path: readonly string[],
	allowedPrefixes?: readonly string[],
): boolean {
	if (allowedPrefixes === undefined) return true;
	if (path.length === 0 || allowedPrefixes.length === 0) return false;
	return allowedPrefixes.some((rawPrefix) => {
		const segments = rawPrefix.split(".").filter((seg) => seg.length > 0);
		return segments.length > 0 && isPathPrefix(segments, path);
	});
}

/** 纯函数：给定按写入顺序排列的修改记录与当前分支节点集合，求出每个 target 的生效修改。 */
export function resolveEffectivePlayerEdits(
	edits: readonly PlayerEdit[],
	pathNodeIds: ReadonlySet<string>,
): Map<string, PlayerEdit> {
	const result = new Map<string, PlayerEdit>();
	for (const edit of edits) {
		if (edit.source === "rejected") continue;
		if (edit.nodeId !== null && !pathNodeIds.has(edit.nodeId)) continue;
		result.set(edit.target, edit);
	}
	return result;
}

/** 纯函数：收集当前分支祖先路径上全部处于锁定状态的状态路径。 */
export function collectLockedStatePaths(
	edits: readonly PlayerEdit[],
	pathNodeIds: ReadonlySet<string>,
): readonly (readonly string[])[] {
	const effective = resolveEffectivePlayerEdits(edits, pathNodeIds);
	const locked: (readonly string[])[] = [];
	for (const edit of effective.values()) {
		if (edit.kind !== "state" || !edit.locked) continue;
		const parsed = parseStateTargetPath(edit.target);
		if (parsed !== null) locked.push(parsed);
	}
	return locked;
}
