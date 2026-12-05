import type { DomainBackgroundJobHandler } from "../domain/background.js";
import { parseJsonOutputObject } from "../domain/json-output.js";
import {
	type LlmClient,
	type LlmMessage,
	NO_CONTINUATION,
} from "../domain/llm.js";
import { normalizeEntityName } from "../entity.js";
import { type JsonObject, isJsonObject } from "../json.js";
import {
	collectPositiveBeliefLines,
	formatKnowerOnlySecretLine,
	readMemoryPrefs,
	readMemorySecrets,
	readMemoryState,
} from "../memory/view.js";
import { readStoryFeatureState } from "../settings/features.js";
import {
	formatAuditorSkillsPrompt,
	readAuditorBannedWords,
	readAuditorSkills,
} from "../settings/skills.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type PlanPhaseTrace,
	clipPlanText,
	isPlanWritingMode,
	prepareAnchor,
	showPlanValue,
} from "./plan-prepare.js";

/** 后台任务类型：正文落定后复查状态矛盾与串戏，结果存成可切换的版本。 */
export const PLAN_REVIEW_JOB_KIND = "plan_review";

/** 复查结果：没有问题时 variantNodeId 为 null，有问题时指向兄弟楼层。 */
export interface PlanReviewRecord {
	readonly nodeId: string;
	readonly issues: readonly string[];
	readonly variantNodeId: string | null;
	readonly phase: PlanPhaseTrace;
	readonly checkedAt: string;
}

function reviewKey(nodeId: string): string {
	return `planReview:${nodeId}`;
}

function readReviewIssues(value: unknown): string[] {
	if (!Array.isArray(value)) {
		throw new Error("规划复查输出.issues 必须是数组");
	}
	return value.map((item, index) => {
		if (typeof item !== "string" || item.trim() === "") {
			throw new Error(`规划复查输出.issues[${index}] 必须是非空字符串`);
		}
		return item.trim();
	});
}

/** 读取某一楼的复查结果；没有复查过时返回 null。 */
export function readPlanReview(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): PlanReviewRecord | null {
	const value = store.getStoryValue(storyId, reviewKey(nodeId));
	if (!isJsonObject(value)) return null;
	const issues = Array.isArray(value.issues)
		? value.issues.filter((item): item is string => typeof item === "string")
		: [];
	const phase = isJsonObject(value.phase) ? value.phase : null;
	if (
		phase === null ||
		typeof phase.name !== "string" ||
		typeof phase.durationMs !== "number"
	) {
		return null;
	}
	return {
		nodeId,
		issues,
		variantNodeId:
			typeof value.variantNodeId === "string" ? value.variantNodeId : null,
		phase: {
			name: phase.name,
			durationMs: phase.durationMs,
			promptTokens:
				typeof phase.promptTokens === "number" ? phase.promptTokens : null,
			completionTokens:
				typeof phase.completionTokens === "number"
					? phase.completionTokens
					: null,
		},
		checkedAt: typeof value.checkedAt === "string" ? value.checkedAt : "",
	};
}

/** 入队判定：规划写法、打开了「复查」，head 是规划写出来的一楼且还没复查过。 */
export function planReviewNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	if (!isPlanWritingMode(store, storyId)) return false;
	if (readStoryFeatureState(store, storyId).values.review !== true)
		return false;
	const anchor = prepareAnchor(store, storyId);
	if (anchor === null) return false;
	if (store.getTurnTrace(anchor)?.plan === undefined) return false;
	return store.getStoryValue(storyId, reviewKey(anchor)) === null;
}

const REVIEW_SYSTEM_PROMPT = [
	"你是规划写法的复查阶段。检查这一楼正文有没有状态矛盾与串戏。",
	"状态矛盾指位置、衣着、伤势、物品、在场者与前文或台账对不上；串戏指让未列入知情者名单的角色引用了私密事实，或违背了角色当前的局部认知，或让不在场的人出现。",
	"只根据给出的材料判断，不要新增设定。",
	'只输出一个 JSON 对象：{"issues":["..."],"rewrite":"修正后的完整正文"}。',
	"没有问题时空数组与空字符串；有问题时 rewrite 输出修正后的完整正文，长度与文风接近原文，只改有矛盾的地方。",
	"不要输出代码块标记、解释或 JSON 之外的任何内容。",
].join("\n");

/**
 * 复查在正文之后单独跑一次后台调用，结果写成兄弟楼层；
 * head 不动，玩家自己切换过去（I7：不阻塞正文显示）。
 */
export function createPlanReviewHandler(
	options: { readonly client?: LlmClient } = {},
): DomainBackgroundJobHandler<StoryStore> {
	return async ({ store, client, job, signal }) => {
		const anchor = prepareAnchor(store, job.storyId);
		if (anchor === null) return;
		if (store.getTurnTrace(anchor)?.plan === undefined) return;
		if (store.getStoryValue(job.storyId, reviewKey(anchor)) !== null) return;
		if (readStoryFeatureState(store, job.storyId).values.review !== true) {
			return;
		}
		const node = store.getNode(anchor);
		if (node === null) return;
		const present = store.getLatestSceneLogOnPath(anchor)?.present ?? [];
		const keys = new Set(present.map((name) => normalizeEntityName(name)));
		const state = readMemoryState(store, job.storyId, anchor)
			.filter((item) =>
				item.path
					.slice(0, -1)
					.some((segment) => keys.has(normalizeEntityName(segment))),
			)
			.slice(0, 10)
			.map(
				(item) =>
					`- ${item.owner} 的${item.item}：${showPlanValue(item.value)}`,
			);
		const presentSet = new Set(present);
		const rawSecrets = readMemorySecrets(store, job.storyId, anchor).slice(
			0,
			6,
		);
		const beliefLines = collectPositiveBeliefLines(
			rawSecrets,
			presentSet.size > 0 ? presentSet : undefined,
		).map((item) => `- ${item.line}`);
		const secretLines = rawSecrets.map(
			(secret) => `- ${formatKnowerOnlySecretLine(secret)}`,
		);
		const secrets = [...beliefLines, ...secretLines];
		const auditorGuidance = formatAuditorSkillsPrompt(
			readAuditorSkills(store, job.storyId),
			readAuditorBannedWords(store, job.storyId),
		);
		const user = [
			`这一楼的正文：\n${node.raw}`,
			present.length > 0 ? `在场者：${present.join("、")}` : "",
			state.length > 0 ? `在场者的状态：\n${state.join("\n")}` : "",
			secrets.length > 0
				? `角色局部认知与私密事实：\n${secrets.join("\n")}`
				: "",
			auditorGuidance ?? "",
		]
			.filter((part) => part !== "")
			.join("\n\n");
		const started = Date.now();
		const result = await (options.client ?? client).complete(
			{
				messages: [
					{ role: "system", content: REVIEW_SYSTEM_PROMPT },
					{ role: "user", content: user },
				],
				temperature: 0.2,
				signal,
			},
			NO_CONTINUATION,
		);
		const phase: PlanPhaseTrace = {
			name: "复查",
			durationMs: Date.now() - started,
			promptTokens: result.usage?.promptTokens ?? null,
			completionTokens: result.usage?.completionTokens ?? null,
		};
		const parsed = parseJsonOutputObject(result.text, "规划复查输出");
		const issues = readReviewIssues(parsed.issues);
		if (typeof parsed.rewrite !== "string") {
			throw new Error("规划复查输出.rewrite 必须是字符串");
		}
		const rewrite = parsed.rewrite.trim();
		if (issues.length > 0 && rewrite === "") {
			throw new Error("规划复查发现了问题，但没有给出修正后的正文");
		}
		const variantNodeId =
			issues.length > 0 && rewrite !== node.raw
				? store.appendReplyVariant(node.id, rewrite).id
				: null;
		const record: JsonObject = {
			nodeId: node.id,
			issues: [...issues],
			variantNodeId,
			phase: {
				name: phase.name,
				durationMs: phase.durationMs,
				promptTokens: phase.promptTokens,
				completionTokens: phase.completionTokens,
			},
			checkedAt: new Date().toISOString(),
		};
		store.setStoryValue(job.storyId, reviewKey(node.id), record);
	};
}

/**
 * 深度写法的自查清单：由程序从状态、正向知情边界、最近节拍、偏好与待埋伏笔生成，
 * 模型交稿前逐项对一遍。清单只陈述事实，不规定怎么写。
 */
export function buildSelfCheckList(
	store: StoryStore,
	storyId: string,
	anchorNodeId: string,
): string[] {
	const scene = store.getLatestSceneLogOnPath(anchorNodeId);
	const present = scene?.present ?? [];
	const keys = new Set(present.map((name) => normalizeEntityName(name)));
	const items: string[] = [];
	const state = readMemoryState(store, storyId, anchorNodeId)
		.filter((item) =>
			item.path
				.slice(0, -1)
				.some((segment) => keys.has(normalizeEntityName(segment))),
		)
		.slice(0, 10);
	if (state.length > 0) {
		items.push(
			`状态对得上：${state.map((item) => `${item.owner} 的${item.item}是${clipPlanText(showPlanValue(item.value), 40)}`).join("；")}`,
		);
	}
	const presentSet = new Set(present);
	const secrets = readMemorySecrets(store, storyId, anchorNodeId).slice(0, 5);
	const beliefChecks = collectPositiveBeliefLines(
		secrets,
		presentSet.size > 0 ? presentSet : undefined,
	);
	if (beliefChecks.length > 0) {
		items.push(
			`角色局部认知核对：${beliefChecks.map((item) => item.line).join("；")}`,
		);
	}
	if (secrets.length > 0) {
		items.push(
			`私密事实仅限知情者知晓：${secrets
				.map(
					(secret) =>
						`仅${secret.knowers.length > 0 ? secret.knowers.join("、") : "暂无"}知晓「${clipPlanText(secret.text, 40)}」`,
				)
				.join("；")}`,
		);
	}
	const beats = store
		.getPathToNode(anchorNodeId)
		.filter((node) => node.role === "assistant")
		.slice(-2)
		.map((node) => store.getSceneLog(node.id)?.beat ?? null)
		.filter((beat): beat is string => beat !== null && beat !== "");
	if (beats.length > 0) {
		items.push(`上两楼的节拍是「${beats.join("、")}」，这一楼换一个节拍`);
	}
	const prefs = readMemoryPrefs(store, storyId, anchorNodeId)
		.filter((pref) => !pref.disabled)
		.slice(0, 6);
	if (prefs.length > 0) {
		items.push(`玩家的偏好：${prefs.map((pref) => pref.text).join("；")}`);
	}
	const promises = store
		.readDirectorLineStates(anchorNodeId)
		.filter((item) => item.line.kind === "promise")
		.slice(0, 4);
	if (promises.length > 0) {
		items.push(
			`还没收的伏笔（合适就埋或收，不合适不用勉强）：${promises.map((item) => item.line.want).join("；")}`,
		);
	}
	return items;
}

export function formatSelfCheckList(items: readonly string[]): string | null {
	if (items.length === 0) return null;
	return `【交稿前自查】先在草稿里写完，再逐项对一遍，有出入就改草稿，然后交稿。\n${items
		.map((item) => `- ${item}`)
		.join("\n")}`;
}
