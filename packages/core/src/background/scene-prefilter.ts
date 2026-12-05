import type {
	SceneLog,
	SceneLogHint,
	SituationParts,
} from "../domain/scene-log.js";
import { readEffectiveEdits } from "../edits/index.js";
import { readMemorySecrets } from "../memory/epistemic.js";
import type { StoryStore } from "../store/story-store.js";

export type ScenePrefilterStore = Pick<
	StoryStore,
	| "getNode"
	| "getSceneLog"
	| "getLatestSceneLogOnPath"
	| "listEntities"
	| "getStorySettings"
	| "listEntityProfiles"
	| "getStoryValue"
	| "listPlayerEdits"
	| "getHead"
	| "getPathToNode"
	| "getStateDiffsAlongPath"
	| "listSceneArchivesAlongPath"
	| "getMemoryEventQuotes"
	| "getEventsForPath"
>;

export interface ScenePrefilterInput {
	readonly store: ScenePrefilterStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly raw: string;
	readonly sceneStarts: boolean;
	readonly suppressZeroLlmSkip?: boolean;
	readonly lastPlayerRaw: string | null;
	readonly parts: SituationParts;
	readonly bannedWords?: readonly string[];
}

export interface ScenePrefilterResult {
	readonly shouldSkipLlm: boolean;
	readonly skipReason: string | null;
	readonly hints: readonly SceneLogHint[];
	readonly carriedPresent: readonly string[];
}

const SHORT_TURN_MAX_CHARS = 160;
const OOC_PATTERNS: readonly RegExp[] = [
	/作为\s*(?:AI|人工智能|语言模型|助手)/i,
	/\bOOC\b/i,
	/\[(?:系统提示|系统消息|旁白注|OOC)\]/i,
	/【(?:系统|作者注|作者按|提示词)】/,
	/打破第四面墙|上下文窗口|提示词约束/,
];

const HARD_FACT_VERBS_OR_NOUNS =
	/[「“"『]|走进|走入|离开|来到|回到|前往|抵达|进入|站在|檐下|房间|教室|走廊|街道|屋里|屋外|手中|手里|递给|拿出|掏出|捡起|收起|交出|合上|打开|翻开|拿起|放下|换上|换了|脱下|穿着|外衣|衣袖|划破|擦伤|淤青|痊愈|包扎|受伤|流血|伤口|昏迷|醒来|死亡|身故|遇害|清晨|正午|黄昏|夜晚|午夜|次日|第二天|几天后|点钟|线索|秘密|真相|证据|发现|告知|得知|揭露|约定|承诺|告别|散场/;

const USER_WILL_SIGNAL_RE =
	/不要|别|以后|记住|禁止|保持|不喜欢|偏好|希望|千万|务必|少写|多写/;

const LEARNING_VERB_RE = /告诉|得知|发现|看到|听见|揭露|坦白|说明|交代|读到/;

function isClauseLearningTerm(raw: string, term: string): boolean {
	const clauses = raw.split(/[，,。！？!?；;\n\r]+/);
	const matchingClauses = clauses.filter((clause) => clause.includes(term));
	if (matchingClauses.length === 0) {
		const idx = raw.indexOf(term);
		if (idx === -1) return false;
		const start = Math.max(0, idx - 16);
		const end = Math.min(raw.length, idx + term.length + 16);
		return LEARNING_VERB_RE.test(raw.slice(start, end));
	}
	return matchingClauses.every((clause) => LEARNING_VERB_RE.test(clause));
}

const STOPWORDS = new Set([
	"已经",
	"刚才",
	"现在",
	"其实",
	"因为",
	"所以",
	"如果",
	"虽然",
	"但是",
	"自己",
	"知道",
	"事情",
	"这个",
	"那个",
	"这里",
	"那里",
	"什么",
	"怎么",
]);

function readStoryBannedWords(
	store: Pick<ScenePrefilterStore, "getStoryValue">,
	storyId: string,
	extra?: readonly string[],
): string[] {
	const words: string[] = [];
	const seen = new Set<string>();
	const add = (value: unknown) => {
		if (typeof value !== "string") return;
		const trimmed = value.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) return;
		seen.add(trimmed);
		words.push(trimmed);
	};
	for (const item of extra ?? []) add(item);
	const raw = store.getStoryValue(storyId, "memory.banned_words");
	if (Array.isArray(raw)) {
		for (const item of raw) add(item);
	}
	return words;
}

function extractSalientSecretTerms(fact: string): string[] {
	const terms = new Set<string>();
	for (const m of fact.matchAll(/[「“"『]([^」”"』]{2,16})[」”"』]/g)) {
		const candidate = m[1]?.trim() ?? "";
		if (candidate.length >= 2 && !STOPWORDS.has(candidate)) {
			terms.add(candidate);
		}
	}
	for (const m of fact.matchAll(/[\p{Script=Han}]{2,}/gu)) {
		const run = m[0];
		if (run === undefined) continue;
		if (run.length <= 6) {
			if (!STOPWORDS.has(run)) terms.add(run);
			continue;
		}
		const step = run.length <= 14 ? 1 : 2;
		for (let i = 0; i <= run.length - 4; i += step) {
			const gram4 = run.slice(i, i + 4);
			if (!STOPWORDS.has(gram4)) terms.add(gram4);
			if (i + 5 <= run.length) {
				const gram5 = run.slice(i, i + 5);
				if (!STOPWORDS.has(gram5)) terms.add(gram5);
			}
		}
		if (!STOPWORDS.has(run.slice(-4))) terms.add(run.slice(-4));
		if (!STOPWORDS.has(run.slice(-5))) terms.add(run.slice(-5));
	}
	return [...terms].slice(0, 16);
}

function resolveKnowerNames(
	idsOrNames: readonly string[],
	entityById: ReadonlyMap<string, string>,
): Set<string> {
	const out = new Set<string>();
	for (const raw of idsOrNames) {
		out.add(raw);
		const mapped = entityById.get(raw);
		if (mapped !== undefined) out.add(mapped);
	}
	return out;
}

function detectInfoLeakHints(
	store: ScenePrefilterStore,
	storyId: string,
	nodeId: string,
	raw: string,
	priorPresent: readonly string[],
): SceneLogHint[] {
	const hints: SceneLogHint[] = [];
	const secrets = readMemorySecrets(store as StoryStore, storyId, nodeId);
	const entities = store.listEntities(storyId);
	const entityById = new Map(entities.map((e) => [e.id, e.name] as const));
	const entityNames = entities.map((e) => e.name);
	const activePresent = new Set<string>(priorPresent);
	for (const name of entityNames) {
		if (raw.includes(name)) activePresent.add(name);
	}
	for (const secret of secrets) {
		if (secret.knowers.length === 0) continue;
		const known = resolveKnowerNames(secret.knowers, entityById);
		const uninformed = [...activePresent].filter((name) => !known.has(name));
		if (uninformed.length === 0) continue;
		const terms = extractSalientSecretTerms(secret.text);
		const hit = terms.find(
			(term) => raw.includes(term) && !isClauseLearningTerm(raw, term),
		);
		if (hit === undefined) continue;
		hints.push({
			kind: "suspectedInfoLeak",
			reason: `在未知情者（${uninformed.join("、")}）在场时疑似提前提及秘密要素「${hit}」`,
			excerpt: hit,
			target: secret.id,
		});
		break;
	}
	// 也检查已读的 entity_profiles.secrets（如有），避免依赖尚未写入 ledger 的秘密遗漏。
	if (hints.length === 0) {
		const secretEdits = readEffectiveEdits(store, storyId, nodeId, "secret");
		for (const profile of store.listEntityProfiles(storyId)) {
			for (const secret of profile.secrets) {
				const edit = secretEdits.get(secret.id);
				if (edit?.disabled) continue;
				if (secret.knownBy.length === 0) continue;
				const known = resolveKnowerNames(secret.knownBy, entityById);
				const uninformed = [...activePresent].filter(
					(name) => !known.has(name),
				);
				if (uninformed.length === 0) continue;
				const terms = extractSalientSecretTerms(secret.fact);
				const hit = terms.find(
					(term) => raw.includes(term) && !isClauseLearningTerm(raw, term),
				);
				if (hit === undefined) continue;
				hints.push({
					kind: "suspectedInfoLeak",
					reason: `在未知情者（${uninformed.join("、")}）在场时疑似提前提及秘密要素「${hit}」`,
					excerpt: hit,
					target: secret.id,
				});
				break;
			}
			if (hints.length > 0) break;
		}
	}
	return hints;
}

function hasNewCastSignal(
	raw: string,
	entities: readonly {
		readonly name: string;
		readonly aliases: readonly string[];
	}[],
	priorPresent: readonly string[],
): boolean {
	const knownPresent = new Set(priorPresent);
	for (const entity of entities) {
		if (knownPresent.has(entity.name)) continue;
		if (raw.includes(entity.name)) return true;
		for (const alias of entity.aliases) {
			if (alias.trim().length > 0 && raw.includes(alias)) return true;
		}
	}
	return false;
}

/**
 * 0-LLM 每楼预筛（Track B-Fast 前置门控）：
 * 1. 检测违禁词、OOC / 元叙事泄露与高熵未公开秘密专名疑似泄密，输出非阻断角标提示；
 * 2. 对无场景变化/无硬事实信号的短过渡回合直接短路（0 次 LLM 调用），沿用上楼在场表。
 */
export function runScenePrefilter(
	input: ScenePrefilterInput,
): ScenePrefilterResult {
	const { store, storyId, nodeId, raw } = input;
	const currentNode = nodeId.length > 0 ? store.getNode(nodeId) : null;
	const existingSelf = nodeId.length > 0 ? store.getSceneLog(nodeId) : null;
	const priorLog: SceneLog | null =
		currentNode !== null && currentNode.parentId !== null
			? store.getLatestSceneLogOnPath(currentNode.parentId)
			: null;
	const hints: SceneLogHint[] = [];

	const bannedWords = readStoryBannedWords(store, storyId, input.bannedWords);
	for (const word of bannedWords) {
		if (raw.includes(word)) {
			hints.push({
				kind: "bannedWords",
				reason: `包含禁用词「${word}」`,
				excerpt: word,
			});
			break;
		}
	}

	for (const pattern of OOC_PATTERNS) {
		const match = pattern.exec(raw);
		if (match !== null) {
			hints.push({
				kind: "suspectedOoc",
				reason: `疑似出现出戏或元叙事表述「${match[0]}」`,
				excerpt: match[0],
			});
			break;
		}
	}

	const priorPresent = priorLog?.present ?? [];
	hints.push(...detectInfoLeakHints(store, storyId, nodeId, raw, priorPresent));

	const trimmed = raw.trim();
	const entities = store.listEntities(storyId);
	const hasWillCue =
		input.parts.will &&
		input.lastPlayerRaw !== null &&
		USER_WILL_SIGNAL_RE.test(input.lastPlayerRaw);
	const hasHardSignal =
		trimmed.length > SHORT_TURN_MAX_CHARS ||
		HARD_FACT_VERBS_OR_NOUNS.test(trimmed) ||
		hasNewCastSignal(trimmed, entities, priorPresent);

	const shouldSkipLlm =
		existingSelf === null &&
		priorLog !== null &&
		!input.sceneStarts &&
		input.suppressZeroLlmSkip !== true &&
		!input.parts.options &&
		!hasWillCue &&
		!hasHardSignal &&
		hints.length === 0;

	return {
		shouldSkipLlm,
		skipReason: shouldSkipLlm
			? "0-LLM 预筛跳过低信号短回合（沿用上楼在场与状态）"
			: null,
		hints,
		carriedPresent: [...priorPresent],
	};
}
