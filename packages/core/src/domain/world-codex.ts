import { assertPlainObject, isJsonObject, rejectUnknownKeys } from "../json.js";

/** 角色在故事花名册中的层级定位。 */
export const CODEX_ROLES_IN_STORY = [
	"protagonist",
	"main",
	"supporting",
	"background",
] as const;

export type CodexRoleInStory = (typeof CODEX_ROLES_IN_STORY)[number];

export const CODEX_ROLE_LABELS: Readonly<Record<CodexRoleInStory, string>> =
	Object.freeze({
		protagonist: "主角",
		main: "主要角色",
		supporting: "配角",
		background: "背景人物",
	});

const CODEX_ROLE_SET: ReadonlySet<string> = new Set(CODEX_ROLES_IN_STORY);

export function isCodexRoleInStory(value: unknown): value is CodexRoleInStory {
	return typeof value === "string" && CODEX_ROLE_SET.has(value);
}

export function assertCodexRoleInStory(
	value: unknown,
	label = "角色定位",
): CodexRoleInStory {
	if (!isCodexRoleInStory(value)) {
		throw new Error(
			`${label} 必须是 ${CODEX_ROLES_IN_STORY.join("、")} 之一，实际为 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 开放伏笔与因果线的状态。 */
export const OPEN_THREAD_STATUSES = [
	"open",
	"advancing",
	"resolved",
	"abandoned",
] as const;

export type OpenThreadStatus = (typeof OPEN_THREAD_STATUSES)[number];

export const OPEN_THREAD_STATUS_LABELS: Readonly<
	Record<OpenThreadStatus, string>
> = Object.freeze({
	open: "未解",
	advancing: "推进中",
	resolved: "已兑现",
	abandoned: "已搁置",
});

const OPEN_THREAD_STATUS_SET: ReadonlySet<string> = new Set(
	OPEN_THREAD_STATUSES,
);

export function isOpenThreadStatus(value: unknown): value is OpenThreadStatus {
	return typeof value === "string" && OPEN_THREAD_STATUS_SET.has(value);
}

export function assertOpenThreadStatus(
	value: unknown,
	label = "伏笔状态",
): OpenThreadStatus {
	if (!isOpenThreadStatus(value)) {
		throw new Error(
			`${label} 必须是 ${OPEN_THREAD_STATUSES.join("、")} 之一，实际为 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

/** 结构化秘密与正向局部认知映射（无负向粉红大象字段）。 */
export interface CodexSecret {
	readonly id: string;
	readonly fact: string;
	readonly knownBy: readonly string[];
	readonly mistakenBeliefs: Readonly<Record<string, string>>;
	readonly unlockWhen?: string;
}

export interface WorldAxiom {
	readonly id: string;
	readonly storyId: string;
	readonly title: string;
	readonly content: string;
	readonly sortOrder: number;
	readonly enabled: boolean;
	readonly updatedAt: string;
}

export interface UpsertWorldAxiomInput {
	readonly id?: string;
	readonly storyId: string;
	readonly title: string;
	readonly content: string;
	readonly sortOrder?: number;
	readonly enabled?: boolean;
	readonly updatedAt?: string;
}

export interface EntityProfile {
	readonly entityId: string;
	readonly storyId: string;
	readonly roleInStory: CodexRoleInStory;
	readonly summary: string;
	readonly publicProfile: string;
	readonly deepProfile: string;
	readonly secrets: readonly CodexSecret[];
	readonly habits: readonly string[];
	readonly updatedAt: string;
}

export interface UpsertEntityProfileInput {
	readonly entityId: string;
	readonly storyId: string;
	readonly roleInStory: CodexRoleInStory;
	readonly summary?: string;
	readonly publicProfile?: string;
	readonly deepProfile?: string;
	readonly secrets?: readonly CodexSecret[];
	readonly habits?: readonly string[];
	readonly updatedAt?: string;
}

export interface EntityRelation {
	readonly id: string;
	readonly storyId: string;
	readonly sourceEntityId: string;
	readonly relationType: string;
	readonly targetEntityId: string;
	readonly note: string;
	readonly anchorNodeId: string | null;
	readonly supersededAtNodeId?: string | null;
	readonly updatedAt: string;
}

export interface UpsertEntityRelationInput {
	readonly id?: string;
	readonly storyId: string;
	readonly sourceEntityId: string;
	readonly relationType: string;
	readonly targetEntityId: string;
	readonly note?: string;
	readonly anchorNodeId?: string | null;
	readonly supersededAtNodeId?: string | null;
	readonly updatedAt?: string;
}

export interface OpenThread {
	readonly id: string;
	readonly storyId: string;
	readonly title: string;
	readonly status: OpenThreadStatus;
	readonly entityIds: readonly string[];
	readonly locationEntityId: string | null;
	readonly sourceNodeId: string | null;
	readonly resolvedNodeId: string | null;
	readonly updatedAt: string;
}

export interface UpsertOpenThreadInput {
	readonly id?: string;
	readonly storyId: string;
	readonly title: string;
	readonly status?: OpenThreadStatus;
	readonly entityIds?: readonly string[];
	readonly locationEntityId?: string | null;
	readonly sourceNodeId?: string | null;
	readonly resolvedNodeId?: string | null;
	readonly updatedAt?: string;
}

export interface WorldCodexUowPort {
	listWorldAxioms(
		storyId: string,
		options?: { readonly enabledOnly?: boolean },
	): WorldAxiom[];
	upsertWorldAxiom(input: UpsertWorldAxiomInput): WorldAxiom;
	deleteWorldAxiom(storyId: string, id: string): boolean;
	getEntityProfile(entityId: string): EntityProfile | null;
	listEntityProfiles(
		storyId: string,
		options?: { readonly roleInStory?: CodexRoleInStory },
	): EntityProfile[];
	upsertEntityProfile(input: UpsertEntityProfileInput): EntityProfile;
	deleteEntityProfile(entityId: string): boolean;
	listEntityRelations(
		storyId: string,
		options?: {
			readonly entityId?: string;
			readonly anchorNodeId?: string | null;
		},
	): EntityRelation[];
	upsertEntityRelation(input: UpsertEntityRelationInput): EntityRelation;
	deleteEntityRelation(storyId: string, id: string): boolean;
	listOpenThreads(
		storyId: string,
		options?: { readonly status?: OpenThreadStatus },
	): OpenThread[];
	upsertOpenThread(input: UpsertOpenThreadInput): OpenThread;
	deleteOpenThread(storyId: string, id: string): boolean;
}

function assertNonEmptyTrimmed(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function assertOptionalStringArray(
	value: unknown,
	label: string,
): readonly string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是字符串数组`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		const trimmed = assertNonEmptyTrimmed(item, `${label} 的成员`);
		if (!seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

export function assertCodexSecret(value: unknown, label = "秘密"): CodexSecret {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(
		record,
		["id", "fact", "knownBy", "mistakenBeliefs", "unlockWhen"],
		label,
	);
	const id = assertNonEmptyTrimmed(record.id, `${label}.id`);
	const fact = assertNonEmptyTrimmed(record.fact, `${label}.fact`);
	const knownBy = assertOptionalStringArray(record.knownBy, `${label}.knownBy`);
	const beliefsRaw =
		record.mistakenBeliefs === undefined ? {} : record.mistakenBeliefs;
	const beliefsObj = assertPlainObject(beliefsRaw, `${label}.mistakenBeliefs`);
	const mistakenBeliefs: Record<string, string> = {};
	for (const [actor, belief] of Object.entries(beliefsObj)) {
		const cleanActor = assertNonEmptyTrimmed(
			actor,
			`${label}.mistakenBeliefs 的角色键`,
		);
		const cleanBelief = assertNonEmptyTrimmed(
			belief,
			`${label}.mistakenBeliefs[${cleanActor}]`,
		);
		mistakenBeliefs[cleanActor] = cleanBelief;
	}
	let unlockWhen: string | undefined;
	if (record.unlockWhen !== undefined && record.unlockWhen !== null) {
		if (typeof record.unlockWhen !== "string") {
			throw new Error(`${label}.unlockWhen 必须是字符串`);
		}
		const trimmed = record.unlockWhen.trim();
		if (trimmed.length > 0) unlockWhen = trimmed;
	}
	return {
		id,
		fact,
		knownBy,
		mistakenBeliefs,
		...(unlockWhen === undefined ? {} : { unlockWhen }),
	};
}

export function assertCodexSecrets(
	value: unknown,
	label = "秘密列表",
): readonly CodexSecret[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	return value.map((item, index) => {
		const secret = assertCodexSecret(item, `${label}[${index}]`);
		if (seen.has(secret.id)) {
			throw new Error(`${label} 包含重复的秘密 id：${secret.id}`);
		}
		seen.add(secret.id);
		return secret;
	});
}

export function parseCodexSecretsJson(
	raw: string,
	label = "secrets_json",
): readonly CodexSecret[] {
	const parsed: unknown = JSON.parse(raw);
	return assertCodexSecrets(parsed, label);
}

export function parseStringListJson(
	raw: string,
	label: string,
): readonly string[] {
	const parsed: unknown = JSON.parse(raw);
	return assertOptionalStringArray(parsed, label);
}

export function extractMistakenBeliefsRecord(
	raw: unknown,
): Record<string, string> {
	if (!isJsonObject(raw)) return {};
	const out: Record<string, string> = {};
	for (const [actor, belief] of Object.entries(raw)) {
		if (
			actor.trim().length > 0 &&
			typeof belief === "string" &&
			belief.trim().length > 0
		) {
			out[actor.trim()] = belief.trim();
		}
	}
	return out;
}

export function codexRolePriority(role: CodexRoleInStory): number {
	switch (role) {
		case "protagonist":
			return 0;
		case "main":
			return 1;
		case "supporting":
			return 2;
		case "background":
			return 3;
	}
}
