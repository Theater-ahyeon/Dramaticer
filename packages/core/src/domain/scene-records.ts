import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import type { TimelineNode } from "../timeline.js";

/** 场次归档后台任务类型。 */
export const SCENE_ARCHIVE_JOB_KIND = "scene_archive";

/** 一场的楼层数上限；到上限强制切一场。 */
export const DEFAULT_MAX_SCENE_FLOORS = 12;

/** 场次结束的原因：场记判定、楼层数达到上限，或玩家直接结束这一场。 */
export const SCENE_BOUNDARIES = [
	"scene-ends",
	"max-floors",
	"player-ends",
] as const;
export type SceneBoundary = (typeof SCENE_BOUNDARIES)[number];

export function isSceneBoundary(value: unknown): value is SceneBoundary {
	return (
		typeof value === "string" &&
		(SCENE_BOUNDARIES as readonly string[]).includes(value)
	);
}

/** 路径上的一场的派生区间；`endNodeId` 为 null 表示这一场还没有结束。 */
export interface SceneSegment {
	/** 这一场第一个助手楼层。 */
	readonly startNodeId: string;
	/** 这一场最后一个助手楼层；没有结束时为 null。 */
	readonly endNodeId: string | null;
	/** 这一场覆盖的助手楼层，按路径顺序。 */
	readonly floorIds: readonly string[];
	readonly boundary: SceneBoundary | null;
}

export function assertMaxSceneFloors(value: number, label: string): number {
	if (!Number.isInteger(value) || value < 1) {
		throw new Error(`${label}必须是正整数`);
	}
	return value;
}

/** 场次结束原因的中文说法；三个来源共用一套措辞。 */
export const SCENE_BOUNDARY_LABELS: Readonly<Record<SceneBoundary, string>> = {
	"scene-ends": "场记判定结束",
	"max-floors": "达到楼层上限",
	"player-ends": "玩家结束这一场",
};

/**
 * 按路径顺序把助手楼层切成场次。场记判定结束的楼层收尾这一场；玩家直接
 * 结束这一场时同样收尾，并记下是玩家结束的；都没有时数到
 * `maxSceneFloors` 个助手楼层强制收尾。消息楼层不计数，也不单独开场。
 */
export function deriveSceneSegments(
	floors: readonly Pick<TimelineNode, "id" | "role">[],
	sceneEnds: (nodeId: string) => boolean,
	maxSceneFloors: number,
	playerEnds: (nodeId: string) => boolean = () => false,
): readonly SceneSegment[] {
	assertMaxSceneFloors(maxSceneFloors, "场次的楼层数上限");
	const scenes: SceneSegment[] = [];
	let start: string | null = null;
	let ids: string[] = [];
	let end: string | null = null;
	let boundary: SceneBoundary | null = null;
	const close = (): void => {
		if (start === null || end === null || boundary === null) return;
		scenes.push({
			startNodeId: start,
			endNodeId: end,
			floorIds: [...ids],
			boundary,
		});
		start = null;
		ids = [];
		end = null;
		boundary = null;
	};
	for (const node of floors) {
		if (node.role !== "assistant") continue;
		if (start === null) start = node.id;
		ids.push(node.id);
		end = null;
		boundary = null;
		if (sceneEnds(node.id)) {
			end = node.id;
			boundary = "scene-ends";
			close();
			continue;
		}
		if (playerEnds(node.id)) {
			end = node.id;
			boundary = "player-ends";
			close();
			continue;
		}
		if (ids.length >= maxSceneFloors) {
			end = node.id;
			boundary = "max-floors";
			close();
		}
	}
	if (start !== null) {
		scenes.push({
			startNodeId: start,
			endNodeId: null,
			floorIds: [...ids],
			boundary: null,
		});
	}
	return scenes;
}

/** 人物档案的四个可更新字段；上次出场由在场记录派生，不单独写。 */
export const CHARACTER_PROFILE_FIELDS = [
	"want",
	"hide",
	"speech",
	"unresolved",
] as const;
export type CharacterProfileField = (typeof CHARACTER_PROFILE_FIELDS)[number];

/** 档案字段的中文说法；注入与界面共用一套措辞。 */
export const CHARACTER_PROFILE_FIELD_LABELS: Readonly<
	Record<CharacterProfileField, string>
> = {
	want: "想要",
	hide: "瞒着",
	speech: "说话样本",
	unresolved: "未了结",
};

/** 单个档案字段的字数上限。 */
export const CHARACTER_PROFILE_TEXT_LIMIT = 500;

/** 角色在之后某一场里被告知的方式：当面告知或听人转述。 */
export const SCENE_INFORMED_VIA = ["told", "relayed"] as const;
export type SceneInformedVia = (typeof SCENE_INFORMED_VIA)[number];

/** 知情途径的中文说法；归档展示与注入共用一套措辞。 */
export const SCENE_INFORMED_VIA_LABELS: Readonly<
	Record<SceneInformedVia, string>
> = {
	told: "当面告知",
	relayed: "转述",
};

/** 一场归档里对某个人物档案的更新；没有变化的字段为 null。 */
export interface SceneProfileUpdate {
	readonly who: string;
	readonly want: string | null;
	readonly hide: string | null;
	readonly speech: string | null;
	readonly unresolved: string | null;
}

/** 这一场里某人得知以前某一场发生的事；`factId` 是那一场的结束楼层。 */
export interface SceneInformed {
	readonly who: string;
	readonly factId: string;
	readonly via: SceneInformedVia;
}

const PROFILE_UPDATE_KEYS = [
	"who",
	"want",
	"hide",
	"speech",
	"unresolved",
] as const;

const INFORMED_KEYS = ["who", "factId", "via"] as const;

export function isSceneInformedVia(value: unknown): value is SceneInformedVia {
	return (
		typeof value === "string" &&
		(SCENE_INFORMED_VIA as readonly string[]).includes(value)
	);
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function readProfileText(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串或 null`);
	}
	const text = value.trim();
	if (text.length === 0) {
		throw new Error(`${label} 不能是空字符串；没有内容时写 null`);
	}
	if (text.length > CHARACTER_PROFILE_TEXT_LIMIT) {
		throw new Error(
			`${label} 不能超过 ${CHARACTER_PROFILE_TEXT_LIMIT} 字，收到 ${text.length} 字`,
		);
	}
	return text;
}

/** 校验归档里的一条人物档案更新。 */
export function assertSceneProfileUpdate(
	value: unknown,
	label: string,
): SceneProfileUpdate {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, PROFILE_UPDATE_KEYS, label);
	const update: SceneProfileUpdate = {
		who: requireNonEmptyString(record.who, `${label}.who`),
		want: readProfileText(record.want, `${label}.want`),
		hide: readProfileText(record.hide, `${label}.hide`),
		speech: readProfileText(record.speech, `${label}.speech`),
		unresolved: readProfileText(record.unresolved, `${label}.unresolved`),
	};
	if (
		update.want === null &&
		update.hide === null &&
		update.speech === null &&
		update.unresolved === null
	) {
		throw new Error(`${label} 至少要有一个字段有内容`);
	}
	return update;
}

/** 校验一组档案更新；同一个人在同一场里只能出现一次。 */
export function assertSceneProfileUpdates(
	value: unknown,
	label: string,
): readonly SceneProfileUpdate[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	const updates: SceneProfileUpdate[] = [];
	for (const [index, item] of value.entries()) {
		const update = assertSceneProfileUpdate(item, `${label}[${index}]`);
		if (seen.has(update.who)) {
			throw new Error(`${label} 里的人物重复：${update.who}`);
		}
		seen.add(update.who);
		updates.push(update);
	}
	return updates;
}

/** 校验归档里的一条知情记录。 */
export function assertSceneInformed(
	value: unknown,
	label: string,
): SceneInformed {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, INFORMED_KEYS, label);
	if (!isSceneInformedVia(record.via)) {
		throw new Error(
			`${label}.via 只能是 ${SCENE_INFORMED_VIA.join(" 或 ")}，收到 ${JSON.stringify(record.via)}`,
		);
	}
	return {
		who: requireNonEmptyString(record.who, `${label}.who`),
		factId: requireNonEmptyString(record.factId, `${label}.factId`),
		via: record.via,
	};
}

/** 校验一组知情记录；同一个人对同一场的记录只能有一条。 */
export function assertSceneInformedList(
	value: unknown,
	label: string,
): readonly SceneInformed[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	const entries: SceneInformed[] = [];
	for (const [index, item] of value.entries()) {
		const entry = assertSceneInformed(item, `${label}[${index}]`);
		const key = `${entry.who}\u0000${entry.factId}`;
		if (seen.has(key)) {
			throw new Error(`${label} 里的记录重复：${entry.who} 对 ${entry.factId}`);
		}
		seen.add(key);
		entries.push(entry);
	}
	return entries;
}

/** 档案更新与知情记录只能指向这一场的在场者。 */
export function assertSceneArchiveLinks(
	present: readonly string[],
	profiles: readonly SceneProfileUpdate[],
	informed: readonly SceneInformed[],
	label: string,
): void {
	const names = new Set(present);
	for (const update of profiles) {
		if (!names.has(update.who)) {
			throw new Error(
				`${label}.profiles 里的人物不在这场：${update.who}；在场者为 ${present.join("、")}`,
			);
		}
	}
	for (const entry of informed) {
		if (!names.has(entry.who)) {
			throw new Error(
				`${label}.informed 里的人物不在这场：${entry.who}；在场者为 ${present.join("、")}`,
			);
		}
	}
}

/** 读取时只依赖场次归档的这些字段，避免读写两侧互相引用。 */
export interface ProfileSceneArchive {
	readonly endNodeId: string;
	readonly startNodeId: string;
	readonly summary: string;
	readonly present: readonly string[];
	readonly cluesOpened: readonly string[];
	readonly profiles: readonly SceneProfileUpdate[];
	readonly informed: readonly SceneInformed[];
}

export interface CharacterProfileScene {
	readonly endNodeId: string;
	readonly startNodeId: string;
}

/** 一条带出处场次的档案内容。 */
export interface CharacterProfileNote {
	readonly field: CharacterProfileField;
	readonly text: string;
	readonly sceneEndNodeId: string;
	readonly sceneStartNodeId: string;
}

/** 一个人物沿当前路径累加出的档案。 */
export interface CharacterProfile {
	readonly who: string;
	readonly notes: readonly CharacterProfileNote[];
	readonly lastScene: CharacterProfileScene | null;
}

const STATE_CHANGE_KEYS = ["path", "change"] as const;
const SCENE_BOUNDARIES_TEXT = "scene-ends、max-floors 或 player-ends";

/** 一条状态变化：这一场改过的台账路径与变化内容。 */
export interface SceneStateChange {
	readonly path: readonly string[];
	readonly change: string;
}

/** 一场结束时的归档；按结束楼层保存，同一场次只有一行。 */
export interface SceneArchive {
	readonly endNodeId: string;
	readonly storyId: string;
	readonly startNodeId: string;
	readonly floorCount: number;
	readonly boundary: SceneBoundary;
	readonly summary: string;
	readonly present: readonly string[];
	readonly profiles: readonly SceneProfileUpdate[];
	readonly informed: readonly SceneInformed[];
	readonly stateChanges: readonly SceneStateChange[];
	readonly cluesOpened: readonly string[];
	readonly cluesClosed: readonly string[];
	readonly createdAt: string;
}

export interface NewSceneArchive {
	readonly endNodeId: string;
	readonly storyId: string;
	readonly startNodeId: string;
	readonly floorCount: number;
	readonly boundary: SceneBoundary;
	readonly summary: string;
	readonly present: readonly string[];
	readonly profiles: readonly SceneProfileUpdate[];
	readonly informed: readonly SceneInformed[];
	readonly stateChanges: readonly SceneStateChange[];
	readonly cluesOpened: readonly string[];
	readonly cluesClosed: readonly string[];
	readonly createdAt?: string;
}

/** 校验存储里的一条状态变化；路径只查形状。 */
export function assertSceneStateChange(
	value: unknown,
	label: string,
): SceneStateChange {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, STATE_CHANGE_KEYS, label);
	if (!Array.isArray(record.path) || record.path.length === 0) {
		throw new Error(`${label}.path 必须是字符串组成的非空数组`);
	}
	const path: string[] = [];
	for (const [index, segment] of record.path.entries()) {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`${label}.path[${index}] 必须是非空字符串`);
		}
		path.push(segment);
	}
	return {
		path,
		change: requireNonEmptyString(record.change, `${label}.change`),
	};
}

/** 校验存储里的一组状态变化；错误信息带序号。 */
export function assertSceneStateChanges(
	value: unknown,
	label: string,
): readonly SceneStateChange[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value.map((item, index) =>
		assertSceneStateChange(item, `${label}[${index}]`),
	);
}

function readSceneStringArray(
	value: unknown,
	label: string,
): readonly string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	const result: string[] = [];
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw new Error(`${label}[${index}] 必须是非空字符串`);
		}
		const text = item.trim();
		if (seen.has(text)) continue;
		seen.add(text);
		result.push(text);
	}
	return result;
}

/** 供存储层读取时复用的完整校验；返回字段齐全的副本。 */
export function assertNewSceneArchive(input: NewSceneArchive): NewSceneArchive {
	const startNodeId = requireNonEmptyString(
		input.startNodeId,
		"场次归档的起始楼层 id",
	);
	const endNodeId = requireNonEmptyString(
		input.endNodeId,
		"场次归档的结束楼层 id",
	);
	if (!isSceneBoundary(input.boundary)) {
		throw new Error(
			`场次归档的结束原因只能是 ${SCENE_BOUNDARIES_TEXT}：${String(input.boundary)}`,
		);
	}
	if (!Number.isInteger(input.floorCount) || input.floorCount < 1) {
		throw new Error("场次归档的楼层数必须是正整数");
	}
	const present = readSceneStringArray(input.present, "场次归档的 present");
	const profiles = assertSceneProfileUpdates(
		input.profiles,
		"场次归档的 profiles",
	);
	const informed = assertSceneInformedList(
		input.informed,
		"场次归档的 informed",
	);
	assertSceneArchiveLinks(present, profiles, informed, "场次归档");
	return {
		endNodeId,
		storyId: requireNonEmptyString(input.storyId, "场次归档的故事 id"),
		startNodeId,
		floorCount: input.floorCount,
		boundary: input.boundary,
		summary: requireNonEmptyString(input.summary, "场次归档的摘要"),
		present,
		profiles,
		informed,
		stateChanges: assertSceneStateChanges(
			input.stateChanges,
			"场次归档的 stateChanges",
		),
		cluesOpened: readSceneStringArray(
			input.cluesOpened,
			"场次归档的 cluesOpened",
		),
		cluesClosed: readSceneStringArray(
			input.cluesClosed,
			"场次归档的 cluesClosed",
		),
	};
}
