import {
	DIRECTOR_PUSH_LABELS,
	type DirectorPush,
	formatDirectorLine,
	readPlayerIntent,
} from "../direction/lines.js";
import type { DomainBackgroundJobHandler } from "../domain/background.js";
import {
	type LlmClient,
	type LlmMessage,
	NO_CONTINUATION,
	buildPromptCacheKey,
} from "../domain/llm.js";
import {
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import { readEffectiveLore } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import { readSceneGoal } from "../ledger/scene-goal.js";
import {
	collectPositiveBeliefLines,
	compileWikiPages,
	formatKnowerOnlySecretLine,
	readMemorySecrets,
	readMemoryState,
} from "../memory/view.js";
import { readStoryFeatureState } from "../settings/features.js";
import { readStoryPluginScopeState } from "../settings/story-plugins.js";
import { WRITING_MODE_KEY } from "../settings/writing.js";
import type { StoryStore } from "../store/story-store.js";

/**
 * 规划写法：程序规定的固定阶段，每个阶段一次调用（I6、I7）。
 * 准备阶段最多三个，之后是正文；复查在后台，不阻塞正文显示。
 */
export const PLAN_PREP_PHASES = ["挑记忆", "角色意图", "定计划"] as const;

/**
 * 规划写法一楼的固定顺序：写完计划再写正文，最后由后台复查。
 * 顺序与阶段上限都由这个常量决定，写进 Trace 的就是它。
 */
export const PLAN_TURN_STEPS = [...PLAN_PREP_PHASES, "正文", "复查"] as const;

/** 规划写法一楼的阶段上限：三个准备阶段、正文、可选的复查。 */
export const MAX_PLAN_PHASES = PLAN_TURN_STEPS.length;

/** 准备阶段里每段材料最多带进去的字数；只防失控，不为省字数压缩内容。 */
const CLIP = 400;

/** 一次角色意图最多考虑的在场角色数；每个角色单独一次调用。 */
const MAX_INTENT_CHARACTERS = 4;

export interface PlanPhaseTrace {
	readonly name: string;
	readonly durationMs: number;
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
	readonly calls?: number;
	readonly model?: string;
	readonly channel?: string | null;
	readonly cachedTokens?: number | null;
}

/** 写进 Trace 的规划记录：固定的阶段顺序、实际走过的阶段，是不是用了提前备好的结果。 */
export interface PlanTurnTrace {
	readonly prepared: boolean;
	/** 程序规定的阶段顺序；数量由 MAX_PLAN_PHASES 封顶。 */
	readonly schedule: readonly string[];
	readonly phases: readonly PlanPhaseTrace[];
}

export interface PlanPreparation {
	/** 交给正文调用的一段参考；模型可以不采纳（I13）。 */
	readonly text: string;
	readonly trace: PlanTurnTrace;
}

export interface PlanPhasesInput {
	readonly store: StoryStore;
	readonly client: LlmClient;
	readonly storyId: string;
	/** 玩家输入之前的最后一楼；准备阶段只读到这里。 */
	readonly anchorNodeId: string;
	readonly playerMessage: string;
	readonly push: DirectorPush | null;
	readonly signal?: AbortSignal;
	readonly onProgress?: (phase: string, detail: string) => void;
}

export function clipPlanText(text: string, max = CLIP): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function showPlanValue(value: unknown): string {
	return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

/**
 * 一个角色是否知道某条事件：公开事件（没有知情者或标了 *）人人知道，
 * 其余只算知情者与参与者。自己的状态另由路径判断。
 */
function eventKnownTo(
	event: {
		readonly knowers: readonly string[];
		readonly participants: readonly string[];
	},
	key: string,
): boolean {
	if (event.knowers.length === 0 || event.knowers.includes("*")) return true;
	return [...event.knowers, ...event.participants].some(
		(who) => normalizeEntityName(who) === key,
	);
}

/** 提前备好的结果按归一化后的意图取：推进三档各一个键，行动选项按文字。 */
export function planInputKey(
	playerMessage: string,
	push: DirectorPush | null,
): string {
	const intent = readPlayerIntent(
		playerMessage.length === 0 ? null : playerMessage,
		push,
	);
	if (intent.kind === "push") return `push:${intent.push}`;
	if (intent.kind === "none") return "none";
	return `text:${normalizeEntityName(playerMessage).slice(0, 120)}`;
}

function preparedKey(anchorNodeId: string): string {
	return `prepared:${anchorNodeId}`;
}

function parsePhaseTraceList(value: unknown): PlanPhaseTrace[] {
	if (!Array.isArray(value)) return [];
	const phases: PlanPhaseTrace[] = [];
	for (const item of value) {
		if (
			!isJsonObject(item) ||
			typeof item.name !== "string" ||
			typeof item.durationMs !== "number"
		) {
			continue;
		}
		phases.push({
			name: item.name,
			durationMs: item.durationMs,
			promptTokens:
				typeof item.promptTokens === "number" ? item.promptTokens : null,
			completionTokens:
				typeof item.completionTokens === "number"
					? item.completionTokens
					: null,
			...(typeof item.calls === "number" ? { calls: item.calls } : {}),
			...(typeof item.model === "string" ? { model: item.model } : {}),
			...(typeof item.channel === "string" || item.channel === null
				? { channel: item.channel }
				: {}),
			...(typeof item.cachedTokens === "number" || item.cachedTokens === null
				? { cachedTokens: item.cachedTokens }
				: {}),
		});
	}
	return phases;
}

/** 读取间隙里备好的准备结果；没有命中时返回 null。 */
export function readPreparedPlan(
	store: StoryStore,
	storyId: string,
	anchorNodeId: string,
	playerMessage: string,
	push: DirectorPush | null,
): PlanPreparation | null {
	const value = store.getStoryValue(storyId, preparedKey(anchorNodeId));
	if (!isJsonObject(value)) return null;
	const hit = value[planInputKey(playerMessage, push)];
	if (!isJsonObject(hit) || typeof hit.text !== "string") return null;
	return {
		text: hit.text,
		trace: {
			prepared: true,
			schedule: PLAN_TURN_STEPS,
			phases: parsePhaseTraceList(hit.phases),
		},
	};
}

function addTokens(
	previous: number | null,
	next: number | null,
): number | null {
	if (previous === null && next === null) return null;
	return (previous ?? 0) + (next ?? 0);
}

/**
 * 一个阶段里可能有多角色各一次调用；同名阶段合并成一条记录，
 * Trace 里的阶段数与顺序仍然只由 PLAN_TURN_STEPS 决定。
 */
function addPhaseTrace(
	phases: PlanPhaseTrace[],
	name: string,
	durationMs: number,
	usage: {
		readonly promptTokens: number | null;
		readonly completionTokens: number | null;
		readonly cachedTokens?: number | null;
	} | null,
	meta?: {
		readonly calls?: number;
		readonly model?: string;
		readonly channel?: string | null;
	},
): void {
	const index = phases.findIndex((phase) => phase.name === name);
	const promptTokens = usage?.promptTokens ?? null;
	const completionTokens = usage?.completionTokens ?? null;
	const cachedTokens = usage?.cachedTokens ?? null;
	const calls = meta?.calls ?? 1;
	if (index < 0) {
		phases.push({
			name,
			durationMs,
			promptTokens,
			completionTokens,
			calls,
			...(meta?.model ? { model: meta.model } : {}),
			...(meta?.channel !== undefined ? { channel: meta.channel } : {}),
			...(cachedTokens !== null ? { cachedTokens } : {}),
		});
		return;
	}
	const previous = phases[index];
	if (previous === undefined) return;
	const nextCached = addTokens(previous.cachedTokens ?? null, cachedTokens);
	phases[index] = {
		name,
		durationMs: previous.durationMs + durationMs,
		promptTokens: addTokens(previous.promptTokens, promptTokens),
		completionTokens: addTokens(previous.completionTokens, completionTokens),
		calls: (previous.calls ?? 1) + calls,
		...(meta?.model || previous.model
			? { model: meta?.model ?? previous.model }
			: {}),
		...(meta?.channel !== undefined || previous.channel !== undefined
			? { channel: meta?.channel ?? previous.channel ?? null }
			: {}),
		...(nextCached !== null ? { cachedTokens: nextCached } : {}),
	};
}

async function ask(
	input: PlanPhasesInput,
	name: string,
	system: string,
	user: string,
	phases: PlanPhaseTrace[],
): Promise<string> {
	const started = Date.now();
	const messages: LlmMessage[] = [
		{ role: "system", content: system },
		{ role: "user", content: user },
	];
	const result = await input.client.complete(
		{
			messages,
			temperature: 0.3,
			cacheBreakpoints: {
				bp1MessageIndex: 0,
				bp2MessageIndex: null,
				bp3MessageIndex: null,
			},
			promptCacheKey: buildPromptCacheKey(input.storyId, "planner"),
			signal: input.signal,
		},
		NO_CONTINUATION,
	);
	const resolved = resolveLlmUsageTokens(result.usage, {
		promptTokens: estimateLlmMessagesTokens(messages),
		completionTokens: estimateLlmOutputTokens(result.text, result.reasoning),
	});
	addPhaseTrace(
		phases,
		name,
		Date.now() - started,
		{
			promptTokens: resolved.promptTokens,
			completionTokens: resolved.completionTokens,
			cachedTokens: resolved.cachedTokens,
		},
		{
			calls: result.cached === true ? 0 : Math.max(1, result.attempts ?? 1),
			model: result.model,
			channel: result.channel,
		},
	);
	return result.text.trim();
}

/**
 * 跑完三个准备阶段。任何一个阶段失败都不让这一楼失败：
 * 已经得到的部分照常交给正文，剩下的阶段跳过。
 */
export async function runPlanPhases(
	input: PlanPhasesInput,
): Promise<PlanPreparation> {
	const { store, storyId, anchorNodeId } = input;
	const phases: PlanPhaseTrace[] = [];
	const path = store.getPathToNode(anchorNodeId);
	const recent = path
		.slice(-4)
		.map(
			(node) =>
				`${node.role === "user" ? "玩家" : "正文"}：${clipPlanText(node.raw, 600)}`,
		)
		.join("\n");
	const playerLine =
		input.push !== null
			? `玩家把方向交了出来：${DIRECTOR_PUSH_LABELS[input.push]}。`
			: `玩家这一轮写的是：${input.playerMessage}`;
	const pages = compileWikiPages(store, storyId, anchorNodeId);
	const state = readMemoryState(store, storyId, anchorNodeId);
	const secrets = readMemorySecrets(store, storyId, anchorNodeId);
	const lore = readEffectiveLore(store, storyId, anchorNodeId).filter(
		(entry) => !entry.constant,
	);
	const scene = store.getLatestSceneLogOnPath(anchorNodeId);
	const sceneGoal = readSceneGoal(store, storyId, anchorNodeId);
	const present = (scene?.present ?? []).slice(0, MAX_INTENT_CHARACTERS);
	const sections: string[] = [];

	try {
		// 阶段一：从目录里挑这一轮用得上的页面与设定，正文不用再全量带。
		input.onProgress?.("挑记忆", "从百科与设定的目录里挑这一轮用得上的");
		const catalog = [
			...pages.map((page, index) => ({
				id: `p${index}`,
				label: `${page.kind} ${page.name}`,
				body: [
					page.lead,
					...page.sections.flatMap((section) =>
						section.statements
							.filter((statement) => !statement.old)
							.slice(-6)
							.map((statement) => statement.text),
					),
				]
					.filter((line) => line !== "")
					.join("；"),
			})),
			...lore.slice(0, 80).map((entry, index) => ({
				id: `l${index}`,
				label: `设定 ${entry.name}`,
				body: entry.content,
			})),
		];
		let picked: typeof catalog = [];
		if (catalog.length > 0) {
			const answer = await ask(
				input,
				"挑记忆",
				'你在为下一楼正文准备材料。从目录里挑出这一轮最可能用到的条目，最多 6 条。只输出一个 JSON 数组，元素是条目的 id，例如 ["p0","l3"]；不要解释。',
				`${playerLine}\n\n最近的楼层：\n${recent}\n\n目录：\n${catalog
					.map((item) => `${item.id} ${item.label}`)
					.join("\n")}`,
				phases,
			);
			const ids = new Set(answer.match(/[pl]\d+/g) ?? []);
			picked = catalog.filter((item) => ids.has(item.id)).slice(0, 6);
		}
		if (picked.length > 0) {
			sections.push(
				`这一轮用得上的记忆与设定：\n${picked
					.map((item) => `- ${item.label}：${clipPlanText(item.body)}`)
					.join("\n")}`,
			);
		}

		// 阶段二：在场角色各凭自己知道的事提出意图。每个角色相互隔离、彼此独立，并行执行缩短延迟。
		if (present.length > 0) {
			input.onProgress?.("角色意图", `${present.join("、")}各自想做什么`);
			const events = store.getEventsForPath(anchorNodeId, { limit: 1000 });
			const intentResults = await Promise.all(
				present.map(async (name) => {
					const key = normalizeEntityName(name);
					const known = events
						.filter((event) => eventKnownTo(event, key))
						.slice(-10)
						.map((event) => `- ${event.text}`);
					const told = secrets
						.filter((secret) =>
							secret.knowers.some((who) => normalizeEntityName(who) === key),
						)
						.slice(0, 6)
						.map((secret) => `- ${secret.text}`);
					const own = state
						.filter((item) =>
							item.path
								.slice(0, -1)
								.some((segment) => normalizeEntityName(segment) === key),
						)
						.slice(0, 8)
						.map((item) => `- ${item.item}：${showPlanValue(item.value)}`);
					const want =
						sceneGoal?.present.find((actor) => actor.who === name)?.want ??
						null;
					const material = [
						`【${name}】`,
						want === null ? "" : `这一场想要：${want}`,
						own.length > 0 ? `自己的状态：\n${own.join("\n")}` : "",
						known.length > 0
							? `知道的事：\n${known.join("\n")}`
							: "知道的事：没有记录",
						told.length > 0
							? `自己知道、别人未必知道：\n${told.join("\n")}`
							: "",
					]
						.filter((line) => line !== "")
						.join("\n");
					const intent = await ask(
						input,
						"角色意图",
						`你只写「${name}」一个人此刻想做什么、会怎么做。下面只有「${name}」自己知道的事；不要提到这一段之外的人、事或秘密。只输出一行，格式「${name}：意图」，不要解释。`,
						`${playerLine}\n\n${material}`,
						phases,
					);
					return intent;
				}),
			);
			const intents = intentResults.filter((intent) => intent !== "");
			if (intents.length > 0) {
				sections.push(`在场角色的意图：\n${intents.join("\n")}`);
			}
		}

		// 阶段三：把上面的材料收成这一楼的计划。只写局面，不写写作命令。
		input.onProgress?.("定计划", "这一楼要发生什么");
		const presentSet = new Set(present);
		const restrictedSecrets = secrets.slice(0, 6);
		const beliefLines = collectPositiveBeliefLines(
			restrictedSecrets,
			presentSet.size > 0 ? presentSet : undefined,
		).map((item) => `- ${item.line}`);
		const secretLines = restrictedSecrets.map(
			(secret) => `- ${formatKnowerOnlySecretLine(secret)}`,
		);
		const epistemicMaterial = [...beliefLines, ...secretLines];
		const lines = store
			.readDirectorLineStates(anchorNodeId)
			.slice(0, 6)
			.map((item) => `- ${formatDirectorLine(item.line)}`);
		const plan = await ask(
			input,
			"定计划",
			"根据材料写出下一楼的计划：三到五行，每行一件这一楼里会发生的事，按先后排。玩家写了自己的行动时，计划必须从他的行动开始并且只顺着它展开。不要写文风要求，不要替玩家角色做决定。",
			[
				playerLine,
				`最近的楼层：\n${recent}`,
				...sections,
				epistemicMaterial.length > 0
					? `角色局部认知与私密事实：\n${epistemicMaterial.join("\n")}`
					: "",
				input.push !== null && lines.length > 0
					? `在走的剧情线：\n${lines.join("\n")}`
					: "",
			]
				.filter((part) => part !== "")
				.join("\n\n"),
			phases,
		);
		if (plan !== "") sections.push(`这一楼的计划：\n${plan}`);
	} catch (error) {
		if (input.signal?.aborted) throw error;
		// 准备阶段出错不挡住正文：有多少用多少。
		input.onProgress?.("定计划", "准备阶段没有走完，直接写正文");
	}

	if (phases.length > MAX_PLAN_PHASES) {
		throw new Error(
			`规划写法一楼最多 ${MAX_PLAN_PHASES} 个阶段，实际记了 ${phases.length} 个`,
		);
	}

	return {
		text:
			sections.length === 0
				? ""
				: `【本轮准备】以下是写这一楼之前理出来的材料，供参考，可以不照着写。\n\n${sections.join("\n\n")}`,
		trace: { prepared: false, schedule: PLAN_TURN_STEPS, phases },
	};
}

/** 这个故事现在是不是规划写法（需故事级手动开启 `native.plan-mode` 实验插件，I6）。 */
export function isPlanWritingMode(store: StoryStore, storyId: string): boolean {
	if (store.getStoryValue(storyId, WRITING_MODE_KEY) !== "plan") {
		return false;
	}
	return (
		readStoryPluginScopeState(store, storyId).resolved.switches[
			"native.plan-mode"
		] === true
	);
}

/** 后台任务类型：回复落定后把推进的准备阶段先跑一遍。 */
export const PLAN_PREPARE_JOB_KIND = "plan_prepare";

/** 「提前备好」开关：关掉时既不备，也不吃以前备下的结果。 */
export function isPlanPrepareEnabled(
	store: StoryStore,
	storyId: string,
): boolean {
	return readStoryFeatureState(store, storyId).values.prepare === true;
}

export function prepareAnchor(
	store: StoryStore,
	storyId: string,
): string | null {
	const head = store.getHead(storyId);
	return head !== null && head.role === "assistant" ? head.id : null;
}

/** 入队判定：选了规划写法、打开了「提前备好」，而且这一楼还没有备过。 */
export function planPrepareNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	if (!isPlanWritingMode(store, storyId)) return false;
	if (!isPlanPrepareEnabled(store, storyId)) return false;
	const anchor = prepareAnchor(store, storyId);
	if (anchor === null) return false;
	return store.getStoryValue(storyId, preparedKey(anchor)) === null;
}

/** 间隙里的提前准备：只为推进备一次，命中时回合内只剩一次正文调用（I11）。 */
export function createPlanPrepareHandler(
	options: { readonly client?: LlmClient } = {},
): DomainBackgroundJobHandler<StoryStore> {
	return async ({ store, client, job, signal }) => {
		if (!isPlanPrepareEnabled(store, job.storyId)) return;
		const anchor = prepareAnchor(store, job.storyId);
		if (anchor === null) return;
		if (store.getStoryValue(job.storyId, preparedKey(anchor)) !== null) return;
		const item = { message: "", push: "advance" as DirectorPush };
		const prepared: Record<string, JsonValue> = {};
		// 玩家已经发了新的一楼：不用备了。
		if (store.getHead(job.storyId)?.id !== anchor) return;
		const result = await runPlanPhases({
			store,
			client: options.client ?? client,
			storyId: job.storyId,
			anchorNodeId: anchor,
			playerMessage: item.message,
			push: item.push,
			signal,
		});
		if (result.text !== "") {
			prepared[planInputKey(item.message, item.push)] = {
				text: result.text,
				phases: result.trace.phases.map(
					(phase): JsonObject => ({
						name: phase.name,
						durationMs: phase.durationMs,
						promptTokens: phase.promptTokens,
						completionTokens: phase.completionTokens,
					}),
				),
			};
		}
		store.setStoryValue(job.storyId, preparedKey(anchor), prepared);
	};
}
