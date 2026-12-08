import type { DomainBackgroundJobHandler } from "../domain/background.js";
import type { NpcAgenda } from "../domain/director.js";
import {
	type AgendaTriggerHit,
	type AgendaTriggerReason,
	type NewPendingWorldBeatInput,
	type OffscreenTickResult,
	type PendingWorldBeatVisibility,
	isLivingWorldPaused,
} from "../domain/living-world.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import { type LlmMessage, NO_CONTINUATION } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import { readMemorySecrets } from "./epistemic.js";
import { parseJsonOutputObject } from "./json-output.js";

export const OFFSCREEN_TICK_JOB_KIND = "offscreen_tick";

export interface OffscreenClockEvaluation {
	readonly currentStoryTime: string | null;
	readonly currentLocation: string | null;
	readonly hits: readonly AgendaTriggerHit[];
}

function normalizeTriggerText(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, "");
}

/**
 * 确定性提取故事时间中的可比较数值序（支持 ISO / YYYY-MM-DD HH:MM / 第N天 / 时辰）；
 * 无法提取结构化序时返回 null 并由等值回落接管。
 */
export function extractStoryTimeOrder(value: string): readonly number[] | null {
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	const iso =
		/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2}))?/.exec(
			trimmed,
		);
	if (iso !== null) {
		return [
			Number(iso[1]),
			Number(iso[2]),
			Number(iso[3]),
			Number(iso[4] ?? 0),
			Number(iso[5] ?? 0),
		];
	}
	const day = /第\s*(\d+)\s*[天日]/.exec(trimmed);
	if (day !== null) {
		const hourMatch = /(\d{1,2})\s*[:：点时]/.exec(trimmed);
		const phaseBonus = /黎明|清晨|早/.test(trimmed)
			? 6
			: /上午/.test(trimmed)
				? 9
				: /正午|中午/.test(trimmed)
					? 12
					: /下午|午后/.test(trimmed)
						? 15
						: /黄昏|傍晚/.test(trimmed)
							? 18
							: /夜|子时|深夜/.test(trimmed)
								? 22
								: 0;
		return [
			Number(day[1]),
			hourMatch !== null ? Number(hourMatch[1]) : phaseBonus,
		];
	}
	const numeric = trimmed.match(/\d+/g);
	if (numeric !== null && numeric.length > 0 && numeric.length <= 4) {
		return numeric.map((n) => Number(n));
	}
	return null;
}

export function isStoryTimeDue(current: string, due: string): boolean {
	if (normalizeTriggerText(current) === normalizeTriggerText(due)) {
		return true;
	}
	const curOrder = extractStoryTimeOrder(current);
	const dueOrder = extractStoryTimeOrder(due);
	if (curOrder === null || dueOrder === null) return false;
	const len = Math.min(curOrder.length, dueOrder.length);
	for (let i = 0; i < len; i += 1) {
		const c = curOrder[i] ?? 0;
		const d = dueOrder[i] ?? 0;
		if (c > d) return true;
		if (c < d) return false;
	}
	return curOrder.length >= dueOrder.length;
}

function readCurrentLocation(store: StoryStore, nodeId: string): string | null {
	const snap = store.getStateSnapshot(nodeId).state;
	const scene = isJsonObject(snap.scene) ? snap.scene : null;
	if (scene !== null) {
		const sceneCurrent = isJsonObject(scene.current) ? scene.current : null;
		if (sceneCurrent !== null && typeof sceneCurrent.place === "string") {
			const trimmed = sceneCurrent.place.trim();
			if (trimmed.length > 0) return trimmed;
		}
		if (typeof scene.place === "string") {
			const trimmed = scene.place.trim();
			if (trimmed.length > 0) return trimmed;
		}
		if (typeof scene.location === "string") {
			const trimmed = scene.location.trim();
			if (trimmed.length > 0) return trimmed;
		}
	}
	const locObj = isJsonObject(snap.location) ? snap.location : null;
	if (locObj !== null && typeof locObj.current === "string") {
		const trimmed = locObj.current.trim();
		if (trimmed.length > 0) return trimmed;
	}
	const events = store.getEventsForPath(nodeId, { limit: 10 });
	for (let i = events.length - 1; i >= 0; i -= 1) {
		const loc = events[i]?.location;
		if (typeof loc === "string" && loc.trim().length > 0) {
			return loc.trim();
		}
	}
	return null;
}

function readCurrentStoryTime(
	store: StoryStore,
	nodeId: string,
): string | null {
	const snap = store.getStateSnapshot(nodeId).state;
	const time = isJsonObject(snap.time) ? snap.time : null;
	if (time !== null && typeof time.current === "string") {
		const trimmed = time.current.trim();
		if (trimmed.length > 0) return trimmed;
	}
	const events = store.getEventsForPath(nodeId, { limit: 10 });
	for (let i = events.length - 1; i >= 0; i -= 1) {
		const st = events[i]?.storyTime;
		if (typeof st === "string" && st.trim().length > 0) {
			return st.trim();
		}
	}
	return null;
}

/**
 * 第一层：纯代码 0-LLM 确定性时钟评估。
 * 比较当前故事时间、当前地点与本楼节拍/事件标签，判断哪些离场议程满足触发条件。
 */
export function evaluateOffscreenAgendaClock(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): OffscreenClockEvaluation {
	const agendas = store.listNpcAgendas(storyId);
	const currentStoryTime = readCurrentStoryTime(store, nodeId);
	const currentLocation = readCurrentLocation(store, nodeId);
	if (agendas.length === 0) {
		return { currentStoryTime, currentLocation, hits: [] };
	}
	const sceneLog = store.getSceneLog(nodeId);
	const node = store.getNode(nodeId);
	const nodeEvents = store.getEventsForNode(nodeId);
	const pendingBeats = [
		...store.listPendingWorldBeats(storyId, { status: "pending" }),
		...store.listPendingWorldBeats(storyId, { status: "queued" }),
	];
	const pendingAtNodeByEntity = new Set(
		pendingBeats
			.filter((b) => b.sourceNodeId === nodeId && b.entityId !== null)
			.map((b) => b.entityId as string),
	);
	const tagCorpus = [
		sceneLog?.beat ?? "",
		...(sceneLog?.bits ?? []),
		...nodeEvents.map((ev) => ev.text),
		node?.raw ?? "",
	]
		.join("\n")
		.toLowerCase();

	const hits: AgendaTriggerHit[] = [];
	for (const agenda of agendas) {
		if (
			agenda.lastAdvancedNodeId === nodeId ||
			pendingAtNodeByEntity.has(agenda.entityId)
		) {
			continue;
		}
		const reasons: AgendaTriggerReason[] = [];
		if (
			agenda.dueAtStoryTime !== null &&
			currentStoryTime !== null &&
			isStoryTimeDue(currentStoryTime, agenda.dueAtStoryTime)
		) {
			reasons.push("dueAtStoryTime");
		}
		if (agenda.triggerLocation !== null && currentLocation !== null) {
			const curNorm = normalizeTriggerText(currentLocation);
			const trgNorm = normalizeTriggerText(agenda.triggerLocation);
			if (
				trgNorm.length > 0 &&
				(curNorm.includes(trgNorm) || trgNorm.includes(curNorm))
			) {
				reasons.push("triggerLocation");
			}
		}
		if (agenda.triggerEventTag !== null) {
			const tagNorm = agenda.triggerEventTag.trim().toLowerCase();
			if (tagNorm.length > 0 && tagCorpus.includes(tagNorm)) {
				reasons.push("triggerEventTag");
			}
		}
		if (reasons.length > 0) {
			hits.push({ agenda, reasons });
		}
	}
	return { currentStoryTime, currentLocation, hits };
}

/** 推进第一层 0-LLM 时钟拍数（幂等）并返回命中议程。 */
export function tickOffscreenAgendaClock(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): OffscreenClockEvaluation & { readonly tickedCount: number } {
	const evaluation = evaluateOffscreenAgendaClock(store, storyId, nodeId);
	const tickedCount = store.recordAgendaClockTick(storyId, nodeId);
	return { ...evaluation, tickedCount };
}

export function offscreenTickNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	if (isLivingWorldPaused(store, storyId)) return false;
	const head = store.getHead(storyId);
	if (head === null || head.role !== "assistant") return false;
	const evaluation = evaluateOffscreenAgendaClock(store, storyId, head.id);
	return evaluation.hits.length > 0;
}

const OFFSCREEN_SYSTEM_PROMPT = [
	"你是活体世界幕后推演器。只在议程触发条件命中时做单点推演。",
	"严格遵守信息边界：只使用输入里提供的公开与当前视角已知事实，绝不泄露或暗示任何未在输入出现的秘密。",
	"只输出一个 JSON 对象，不要代码块标记或多余解释，格式如下：",
	'{"advances":[{"entityId":"实体id","progress":"本步具体进展","beat":{"title":"简短标题","summary":"幕后动向摘要","suggestedHook":"可选引入方式","visibility":"offscreen|rumor|approach"}}]}',
	"- visibility 取值：offscreen（纯幕后）、rumor（传闻风声）、approach（人物或事件临近）。",
	"- 只有输入列出的实体可以出现在 advances 里。",
].join("\n");

interface ParsedOffscreenAdvance {
	readonly entityId: string;
	readonly progress: string;
	readonly beat?: {
		readonly title: string;
		readonly summary: string;
		readonly suggestedHook: string;
		readonly visibility: PendingWorldBeatVisibility;
	};
}

function parseOffscreenResponse(
	text: string,
	allowedById: ReadonlyMap<string, NpcAgenda>,
	idByName: ReadonlyMap<string, string>,
): ParsedOffscreenAdvance[] {
	const obj = parseJsonOutputObject(text, "离场单点推演输出");
	if (!Array.isArray(obj.advances)) {
		throw new Error("离场单点推演输出缺少 advances 数组");
	}
	const out: ParsedOffscreenAdvance[] = [];
	const seen = new Set<string>();
	for (const rawItem of obj.advances) {
		if (!isJsonObject(rawItem)) continue;
		const rawId =
			typeof rawItem.entityId === "string"
				? rawItem.entityId.trim()
				: typeof rawItem.npc === "string"
					? rawItem.npc.trim()
					: "";
		if (rawId.length === 0) continue;
		const resolvedId = allowedById.has(rawId)
			? rawId
			: idByName.get(normalizeEntityName(rawId));
		if (resolvedId === undefined || seen.has(resolvedId)) continue;
		const progress =
			typeof rawItem.progress === "string" ? rawItem.progress.trim() : "";
		if (progress.length === 0) continue;
		seen.add(resolvedId);
		let beat: ParsedOffscreenAdvance["beat"];
		if (isJsonObject(rawItem.beat)) {
			const title =
				typeof rawItem.beat.title === "string" ? rawItem.beat.title.trim() : "";
			const summary =
				typeof rawItem.beat.summary === "string"
					? rawItem.beat.summary.trim()
					: "";
			const suggestedHook =
				typeof rawItem.beat.suggestedHook === "string"
					? rawItem.beat.suggestedHook.trim()
					: "";
			const vis = rawItem.beat.visibility;
			const visibility: PendingWorldBeatVisibility =
				vis === "rumor" || vis === "approach" ? vis : "offscreen";
			if (title.length > 0 && summary.length > 0) {
				beat = { title, summary, suggestedHook, visibility };
			}
		}
		out.push({ entityId: resolvedId, progress, ...(beat ? { beat } : {}) });
	}
	return out;
}

function containsMaskedSecretLeak(
	text: string,
	maskedSecrets: readonly string[],
): boolean {
	const normText = text.replace(/\s+/g, "").toLowerCase();
	if (normText.length === 0) return false;
	for (const secret of maskedSecrets) {
		const normSecret = secret.replace(/\s+/g, "").toLowerCase();
		if (normSecret.length === 0) continue;
		if (normText.includes(normSecret)) return true;
		if (normSecret.length >= 6) {
			for (let i = 0; i <= normSecret.length - 6; i += 3) {
				const slice = normSecret.slice(i, i + 6);
				if (normText.includes(slice)) return true;
			}
		}
	}
	return false;
}

/**
 * 第二层：带硬 `viewpoint` 认知掩码的异步单点推演。
 * 未命中任何触发条件时提前返回，消耗 0 次模型调用；命中时最多发起 1 次模型调用。
 */
export async function runOffscreenTickJob(input: {
	readonly store: StoryStore;
	readonly client: Parameters<
		DomainBackgroundJobHandler<StoryStore>
	>[0]["client"];
	readonly storyId: string;
	readonly nodeId: string;
	readonly model?: string;
	readonly signal?: AbortSignal;
}): Promise<OffscreenTickResult> {
	const { store, client, storyId, nodeId } = input;
	if (isLivingWorldPaused(store, storyId)) {
		return {
			tickedCount: 0,
			hitCount: 0,
			llmCalls: 0,
			advancedEntityIds: [],
			createdBeatIds: [],
		};
	}
	const ticked = tickOffscreenAgendaClock(store, storyId, nodeId);
	if (ticked.hits.length === 0) {
		return {
			tickedCount: ticked.tickedCount,
			hitCount: 0,
			llmCalls: 0,
			advancedEntityIds: [],
			createdBeatIds: [],
		};
	}

	const selectedHits = [...ticked.hits]
		.sort((a, b) => b.agenda.importance - a.agenda.importance)
		.slice(0, 3);
	const settings = store.getStorySettings(storyId);
	const viewpoint =
		settings.viewpoint !== null && settings.viewpoint.trim().length > 0
			? settings.viewpoint.trim()
			: null;
	const viewpointNorm =
		viewpoint === null ? null : normalizeEntityName(viewpoint);

	const allSecrets = readMemorySecrets(store, storyId, nodeId);
	const maskedSecrets =
		viewpointNorm === null
			? []
			: allSecrets
					.filter(
						(secret) =>
							!secret.knowers.some(
								(knower) => normalizeEntityName(knower) === viewpointNorm,
							),
					)
					.map((secret) => secret.text);

	const recentEvents = store.getEventsForPath(nodeId, { limit: 40 });
	const visibleEvents =
		viewpointNorm === null
			? recentEvents
			: recentEvents.filter(
					(ev) =>
						ev.knowers.includes("*") ||
						ev.knowers.some(
							(knower) => normalizeEntityName(knower) === viewpointNorm,
						) ||
						ev.participants.some(
							(part) => normalizeEntityName(part) === viewpointNorm,
						),
				);

	const allowedById = new Map<string, NpcAgenda>();
	const idByName = new Map<string, string>();
	const agendaLines: string[] = [];
	for (const hit of selectedHits) {
		const entity = store.getEntity(hit.agenda.entityId);
		if (entity === null) continue;
		allowedById.set(hit.agenda.entityId, hit.agenda);
		idByName.set(normalizeEntityName(entity.name), hit.agenda.entityId);
		for (const alias of entity.aliases) {
			idByName.set(normalizeEntityName(alias), hit.agenda.entityId);
		}
		agendaLines.push(
			`- entityId: ${hit.agenda.entityId} | 角色: ${entity.name} | 触发: ${hit.reasons.join(",")} | 目标: ${hit.agenda.goal} | 既往进度: ${hit.agenda.progress || "无"}`,
		);
	}
	if (agendaLines.length === 0) {
		return {
			tickedCount: ticked.tickedCount,
			hitCount: ticked.hits.length,
			llmCalls: 0,
			advancedEntityIds: [],
			createdBeatIds: [],
		};
	}

	const userPrompt = [
		`当前时间：${ticked.currentStoryTime ?? "未知"}`,
		`当前地点：${ticked.currentLocation ?? "未知"}`,
		viewpoint !== null ? `可见视角：${viewpoint}` : "可见视角：全知",
		"",
		"已知最近事件：",
		...(visibleEvents.length === 0
			? ["（无）"]
			: visibleEvents.slice(-12).map((ev) => `- ${ev.text}`)),
		"",
		"命中触发的离场议程：",
		...agendaLines,
	].join("\n");

	const messages: LlmMessage[] = [
		{ role: "system", content: OFFSCREEN_SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];
	const completion = await client.complete(
		{
			messages,
			model: input.model,
			temperature: 0,
			signal: input.signal,
		},
		NO_CONTINUATION,
	);
	const parsed = parseOffscreenResponse(completion.text, allowedById, idByName);
	if (parsed.length === 0) {
		return {
			tickedCount: ticked.tickedCount,
			hitCount: ticked.hits.length,
			llmCalls: 1,
			advancedEntityIds: [],
			createdBeatIds: [],
		};
	}

	const advances = parsed.map((item) => ({
		entityId: item.entityId,
		progress: item.progress,
	}));
	const beatInputs: NewPendingWorldBeatInput[] = [];
	for (const item of parsed) {
		if (!item.beat) continue;
		const combined = `${item.beat.title}\n${item.beat.summary}\n${item.beat.suggestedHook}`;
		if (
			maskedSecrets.length > 0 &&
			containsMaskedSecretLeak(combined, maskedSecrets)
		) {
			continue;
		}
		beatInputs.push({
			storyId,
			sourceNodeId: nodeId,
			entityId: item.entityId,
			title: item.beat.title,
			summary: item.beat.summary,
			suggestedHook: item.beat.suggestedHook,
			visibility: item.beat.visibility,
			storyTime: ticked.currentStoryTime,
		});
	}

	store.advanceNpcAgendas({ storyId, nodeId, advances });
	const createdBeats =
		beatInputs.length > 0 ? store.insertPendingWorldBeats(beatInputs) : [];
	return {
		tickedCount: ticked.tickedCount,
		hitCount: ticked.hits.length,
		llmCalls: 1,
		advancedEntityIds: advances.map((a) => a.entityId),
		createdBeatIds: createdBeats.map((b) => b.id),
	};
}

export function createOffscreenTickHandler(
	options: { readonly model?: string } = {},
): DomainBackgroundJobHandler<StoryStore> {
	return async ({ store, client, job, signal }) => {
		const nodeId = job.nodeId;
		if (nodeId === null) return;
		await runOffscreenTickJob({
			store,
			client,
			storyId: job.storyId,
			nodeId,
			model: options.model,
			signal,
		});
	};
}
