// StoryStore 的领域仓储：统一模型用量事件写入与跨故事聚合查询（SSOT，严守 I2）。
import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "../../domain/ports.js";
import {
	type CoreStoryCacheHistoryView,
	type CoreUsageStatsView,
	type LlmUsageEventInput,
	type LlmUsageEventRecord,
	type LlmUsageRole,
	type QueryStoryCacheHistoryOptions,
	type QueryUsageStatsOptions,
	type UsageWritingMode,
	estimateLlmOutputTokens,
	formatUsageIsoTimestamp,
	isLlmUsageRole,
	isUsageWritingMode,
	normalizeUsageTimestampMs,
	resolveBackgroundJobRole,
	resolveLlmUsageTokens,
} from "../../domain/usage-stats.js";
import { isJsonObject } from "../../json.js";
import { StoreRepo } from "./base.js";
import {
	type NormalizedStoryCacheSample,
	type NormalizedUsageSample,
	aggregateStoryCacheHistory,
	aggregateUsageSamples,
} from "./usage-aggregate.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_USAGE_DAYS = 30;
const MAX_USAGE_DAYS = 365;

interface UsageEventRow {
	readonly id: number;
	readonly created_at: string;
	readonly role: string;
	readonly source: string;
	readonly mode: string | null;
	readonly model: string;
	readonly channel: string | null;
	readonly calls: number;
	readonly prompt_tokens: number;
	readonly completion_tokens: number;
	readonly total_tokens: number;
	readonly cached_tokens: number | null;
	readonly first_token_ms: number | null;
	readonly duration_ms: number | null;
	readonly estimated: number;
	readonly source_ref: string | null;
	readonly background_job_id: number | null;
	readonly resolved_story_id?: string | null;
}

interface LegacyTraceRow {
	readonly node_id: string;
	readonly created_at: string;
	readonly trace: string;
	readonly node_raw: string | null;
	readonly story_id: string | null;
}

interface LegacyBackgroundRow {
	readonly id: number;
	readonly story_id: string | null;
	readonly kind: string;
	readonly ts: string;
	readonly llm_calls: number;
	readonly llm_tokens: number;
}

interface LegacyAssistantMsgRow {
	readonly conversation_id: string;
	readonly ordinal: number;
	readonly usage: string;
	readonly created_at: string;
	readonly model_alias: string | null;
	readonly story_id: string | null;
}

function extractStoryIdFromSourceRef(sourceRef: string | null): string | null {
	if (sourceRef === null || !sourceRef.startsWith("story:")) return null;
	const hashIdx = sourceRef.lastIndexOf("#");
	const encoded =
		hashIdx > 6 ? sourceRef.slice(6, hashIdx) : sourceRef.slice(6);
	if (encoded.length === 0) return null;
	try {
		return decodeURIComponent(encoded);
	} catch {
		return encoded;
	}
}

function nonNegNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;
}

function nonNegInt(value: unknown): number | null {
	const num = nonNegNumber(value);
	return num === null ? null : Math.round(num);
}

function resolveTraceMode(
	trace: Readonly<Record<string, unknown>>,
): UsageWritingMode {
	if (trace.plan !== undefined && trace.plan !== null) return "plan";
	if (trace.turnMode === "deep") return "deep";
	return "fast";
}

function rowToRecord(row: UsageEventRow): LlmUsageEventRecord {
	const role: LlmUsageRole = isLlmUsageRole(row.role) ? row.role : "other";
	const mode: UsageWritingMode | null = isUsageWritingMode(row.mode)
		? row.mode
		: null;
	return {
		id: row.id,
		createdAt: row.created_at,
		role,
		source: row.source,
		mode,
		model: row.model,
		channel: row.channel,
		calls: row.calls,
		promptTokens: row.prompt_tokens,
		completionTokens: row.completion_tokens,
		totalTokens: row.total_tokens,
		cachedTokens: row.cached_tokens,
		firstTokenMs: row.first_token_ms,
		durationMs: row.duration_ms,
		estimated: row.estimated === 1,
	};
}

export class UsageRepo extends StoreRepo {
	/**
	 * 记录一次模型调用的脱敏用量事件（支持按 `sourceRef` 幂等去重）。
	 * 严守 I2：绝不写入任何故事标题、正文、角色名或密钥。
	 */
	recordLlmUsage(input: LlmUsageEventInput): LlmUsageEventRecord | null {
		const role: LlmUsageRole = isLlmUsageRole(input.role)
			? input.role
			: "other";
		const source =
			typeof input.source === "string" && input.source.trim().length > 0
				? input.source.trim()
				: "unknown";
		const mode: UsageWritingMode | null =
			input.mode !== undefined &&
			input.mode !== null &&
			isUsageWritingMode(input.mode)
				? input.mode
				: null;
		const model =
			typeof input.model === "string" && input.model.trim().length > 0
				? input.model.trim()
				: "unknown";
		const channel =
			typeof input.channel === "string" && input.channel.trim().length > 0
				? input.channel.trim()
				: null;
		const calls = nonNegInt(input.calls) ?? 1;
		const promptTokens = nonNegInt(input.promptTokens) ?? 0;
		const completionTokens = nonNegInt(input.completionTokens) ?? 0;
		const rawTotal = nonNegInt(input.totalTokens);
		const totalTokens =
			rawTotal !== null && rawTotal > 0
				? Math.max(rawTotal, promptTokens + completionTokens)
				: promptTokens + completionTokens;
		if (calls === 0 && totalTokens === 0) return null;
		const cachedTokens =
			input.cachedTokens === undefined || input.cachedTokens === null
				? null
				: nonNegInt(input.cachedTokens);
		const firstTokenMs =
			input.firstTokenMs === undefined || input.firstTokenMs === null
				? null
				: nonNegInt(input.firstTokenMs);
		const durationMs =
			input.durationMs === undefined || input.durationMs === null
				? null
				: nonNegInt(input.durationMs);
		const estimated = input.estimated === true ? 1 : 0;
		const explicitSourceRef =
			typeof input.sourceRef === "string" && input.sourceRef.trim().length > 0
				? input.sourceRef.trim()
				: null;
		const normalizedStoryId =
			typeof input.storyId === "string" && input.storyId.trim().length > 0
				? input.storyId.trim()
				: null;
		const sourceRef =
			explicitSourceRef ??
			(normalizedStoryId !== null
				? `story:${encodeURIComponent(normalizedStoryId)}#${randomUUID()}`
				: null);
		const backgroundJobId =
			typeof input.backgroundJobId === "number" &&
			Number.isInteger(input.backgroundJobId) &&
			input.backgroundJobId > 0
				? input.backgroundJobId
				: null;
		const createdAt = formatUsageIsoTimestamp(input.createdAt);

		const info = this.db
			.prepare(
				`INSERT INTO llm_usage_events
					(created_at, role, source, mode, model, channel, calls,
					 prompt_tokens, completion_tokens, total_tokens, cached_tokens,
					 first_token_ms, duration_ms, estimated, source_ref, background_job_id)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (source_ref) WHERE source_ref IS NOT NULL DO NOTHING`,
			)
			.run(
				createdAt,
				role,
				source,
				mode,
				model,
				channel,
				calls,
				promptTokens,
				completionTokens,
				totalTokens,
				cachedTokens,
				firstTokenMs,
				durationMs,
				estimated,
				sourceRef,
				backgroundJobId,
			);
		if (info.changes === 0 && sourceRef !== null) {
			const existing = this.db
				.prepare("SELECT * FROM llm_usage_events WHERE source_ref = ?")
				.get(sourceRef) as UsageEventRow | undefined;
			return existing ? rowToRecord(existing) : null;
		}
		const inserted = this.db
			.prepare("SELECT * FROM llm_usage_events WHERE id = ?")
			.get(info.lastInsertRowid) as UsageEventRow | undefined;
		return inserted ? rowToRecord(inserted) : null;
	}

	/**
	 * 跨故事聚合最近 `days` 天的全局用量指标：
	 * - 以 `llm_usage_events` 为唯一主账本（覆盖前台流式/非流式、规划阶段、重写、后台、助手、创世工坊、沙箱等）；
	 * - 自动无重复合并存量/直接写入的 `traces`、`background_jobs`、`assistant_messages` 历史记录；
	 * - 所有时间戳均经 `normalizeUsageTimestampMs` 规范为 UTC 毫秒比较，杜绝格式或单位失配。
	 */
	queryUsageStats(options: QueryUsageStatsOptions = {}): CoreUsageStatsView {
		const rawDays = options.days ?? DEFAULT_USAGE_DAYS;
		const days = Math.max(1, Math.min(MAX_USAGE_DAYS, Math.trunc(rawDays)));
		const nowMs = options.nowMs ?? Date.now();
		const generatedAt = new Date(nowMs).toISOString();
		const sinceMs = nowMs - days * DAY_MS;
		const since = new Date(sinceMs).toISOString();
		// 保守下界提前 1 天并截为日期前缀，兼顾 SQLite 空格时间与 ±14h 时区偏移，同时保持索引范围扫描。
		const sinceLowerBound = new Date(sinceMs - DAY_MS)
			.toISOString()
			.slice(0, 10);

		const samples: NormalizedUsageSample[] = [];
		const recordedSourceRefs = new Set<string>();
		const recordedBgJobIds = new Set<number>();

		// 1. 主账本：llm_usage_events（下推 created_at >= ? 走时间索引，同时关联内部 storyId 供稳态命中率排除首轮冷启动）
		const eventRows = this.db
			.prepare(
				`SELECT e.id, e.created_at, e.role, e.source, e.mode, e.model, e.channel, e.calls,
					e.prompt_tokens, e.completion_tokens, e.total_tokens, e.cached_tokens,
					e.first_token_ms, e.duration_ms, e.estimated, e.source_ref, e.background_job_id,
					COALESCE(
						bj.story_id,
						n_trace.story_id,
						n_plan.story_id,
						ac.story_id,
						CASE WHEN ac.id IS NOT NULL THEN 'assistant:' || ac.id ELSE NULL END
					) AS resolved_story_id
				FROM llm_usage_events e
				LEFT JOIN background_jobs bj ON bj.id = e.background_job_id
				LEFT JOIN nodes n_trace
					ON e.source_ref LIKE 'trace:%'
					AND n_trace.id = substr(e.source_ref, 7)
				LEFT JOIN nodes n_plan
					ON e.source_ref LIKE 'plan_phase:%:%'
					AND n_plan.id = substr(e.source_ref, 12, instr(substr(e.source_ref, 12), ':') - 1)
				LEFT JOIN assistant_conversations ac
					ON e.source_ref LIKE 'assistant_msg:%:%'
					AND ac.id = substr(e.source_ref, 15, instr(substr(e.source_ref, 15), ':') - 1)
				WHERE e.created_at >= ?
				ORDER BY e.created_at ASC, e.id ASC`,
			)
			.all(sinceLowerBound) as UsageEventRow[];

		for (const row of eventRows) {
			if (row.source_ref !== null) recordedSourceRefs.add(row.source_ref);
			if (row.background_job_id !== null) {
				recordedBgJobIds.add(row.background_job_id);
			}
			const tsMs = normalizeUsageTimestampMs(row.created_at);
			if (tsMs === null || tsMs < sinceMs) continue;
			const dayKey = new Date(tsMs).toISOString().slice(0, 10);
			const role: LlmUsageRole = isLlmUsageRole(row.role) ? row.role : "other";
			const mode: UsageWritingMode | null = isUsageWritingMode(row.mode)
				? row.mode
				: null;
			const storyId =
				row.resolved_story_id ?? extractStoryIdFromSourceRef(row.source_ref);
			samples.push({
				dayKey,
				role,
				mode,
				model: row.model.trim().length > 0 ? row.model.trim() : "unknown",
				channel:
					row.channel !== null && row.channel.trim().length > 0
						? row.channel.trim()
						: null,
				calls: Math.max(0, row.calls),
				promptTokens: Math.max(0, row.prompt_tokens),
				completionTokens: Math.max(0, row.completion_tokens),
				totalTokens: Math.max(
					row.total_tokens,
					row.prompt_tokens + row.completion_tokens,
				),
				cachedTokens: row.cached_tokens,
				firstTokenMs: row.first_token_ms,
				durationMs: row.duration_ms,
				storyId,
				createdAtMs: tsMs,
			});
		}

		// 2. 兼容存量/直写 traces（下推时间窗口并通过 NOT EXISTS 跳过已入主账本记录，不扫全库 JSON 与 nodes.raw）
		const traceRows = this.db
			.prepare(
				`SELECT traces.node_id, traces.created_at, traces.trace, nodes.raw AS node_raw,
					nodes.story_id AS story_id
				FROM traces
				LEFT JOIN nodes ON nodes.id = traces.node_id
				WHERE traces.created_at >= ?
					AND NOT EXISTS (
						SELECT 1 FROM llm_usage_events e
						WHERE e.source_ref = 'trace:' || traces.node_id
					)
				ORDER BY traces.created_at ASC`,
			)
			.all(sinceLowerBound) as LegacyTraceRow[];

		for (const row of traceRows) {
			const tsMs = normalizeUsageTimestampMs(row.created_at);
			if (tsMs === null || tsMs < sinceMs) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(row.trace);
			} catch {
				continue;
			}
			if (!isJsonObject(parsed)) continue;
			const dayKey = new Date(tsMs).toISOString().slice(0, 10);
			const llm = isJsonObject(parsed.llm) ? parsed.llm : null;
			const usage = llm && isJsonObject(llm.usage) ? llm.usage : null;
			const cache = isJsonObject(parsed.cache) ? parsed.cache : null;
			const timing = isJsonObject(parsed.timing) ? parsed.timing : null;
			const context = isJsonObject(parsed.context) ? parsed.context : null;
			const model =
				llm && typeof llm.model === "string" && llm.model.trim().length > 0
					? llm.model.trim()
					: "unknown";
			const channel =
				llm && typeof llm.channel === "string" && llm.channel.trim().length > 0
					? llm.channel.trim()
					: null;
			if (channel === "demo-showcase") continue;
			const mode = resolveTraceMode(parsed);

			if (!recordedSourceRefs.has(`trace:${row.node_id}`)) {
				const rounds = nonNegInt(llm?.rounds);
				const attempts = nonNegInt(llm?.attempts);
				const abortedEmpty =
					llm?.stopReason === "aborted" &&
					(rounds ?? 0) === 0 &&
					(attempts ?? 0) === 0 &&
					(typeof row.node_raw !== "string" ||
						row.node_raw.trim().length === 0);
				const calls = abortedEmpty
					? 0
					: Math.max(1, rounds ?? 0, attempts ?? 0);
				const cachedFromCache = nonNegInt(cache?.hitTokens);
				const cachedFromUsage = nonNegInt(usage?.cachedTokens);
				const rawPrompt = nonNegInt(usage?.promptTokens);
				const rawCompletion = nonNegInt(usage?.completionTokens);
				const rawTotal = nonNegInt(usage?.totalTokens);
				const fallbackPrompt =
					nonNegInt(context?.totalTokens) ?? nonNegInt(context?.used);
				const fallbackCompletion =
					typeof row.node_raw === "string" && row.node_raw.length > 0
						? estimateLlmOutputTokens(row.node_raw)
						: 0;
				const resolved = resolveLlmUsageTokens(
					{
						promptTokens: rawPrompt,
						completionTokens: rawCompletion,
						totalTokens: rawTotal,
						cachedTokens: cachedFromCache ?? cachedFromUsage,
					},
					llm?.stopReason === "aborted" && calls === 0
						? undefined
						: {
								promptTokens: fallbackPrompt,
								completionTokens: fallbackCompletion,
							},
				);
				samples.push({
					dayKey,
					role: "writer",
					mode,
					model,
					channel,
					calls,
					promptTokens: resolved.promptTokens,
					completionTokens: resolved.completionTokens,
					totalTokens: resolved.totalTokens,
					cachedTokens:
						cachedFromCache ?? cachedFromUsage ?? resolved.cachedTokens,
					firstTokenMs: nonNegInt(timing?.firstTokenMs),
					durationMs: nonNegInt(timing?.durationMs),
					storyId:
						row.story_id ??
						(typeof parsed.storyId === "string" ? parsed.storyId : null),
					createdAtMs: tsMs,
				});
			}

			// 存量规划模式回合内联阶段（prepared === false）
			const plan = isJsonObject(parsed.plan) ? parsed.plan : null;
			if (plan && plan.prepared === false && Array.isArray(plan.phases)) {
				for (let i = 0; i < plan.phases.length; i += 1) {
					if (recordedSourceRefs.has(`plan_phase:${row.node_id}:${i}`)) {
						continue;
					}
					const phase = plan.phases[i];
					if (!isJsonObject(phase)) continue;
					const phasePrompt = nonNegInt(phase.promptTokens) ?? 0;
					const phaseCompletion = nonNegInt(phase.completionTokens) ?? 0;
					const phaseCalls = nonNegInt(phase.calls) ?? 1;
					if (phaseCalls === 0 && phasePrompt === 0 && phaseCompletion === 0) {
						continue;
					}
					const phaseModel =
						typeof phase.model === "string" && phase.model.trim().length > 0
							? phase.model.trim()
							: model;
					const phaseChannel =
						typeof phase.channel === "string" && phase.channel.trim().length > 0
							? phase.channel.trim()
							: channel;
					samples.push({
						dayKey,
						role: "planner",
						mode: null,
						model: phaseModel,
						channel: phaseChannel,
						calls: phaseCalls,
						promptTokens: phasePrompt,
						completionTokens: phaseCompletion,
						totalTokens: phasePrompt + phaseCompletion,
						cachedTokens: nonNegInt(phase.cachedTokens),
						firstTokenMs: null,
						durationMs: nonNegInt(phase.durationMs),
						storyId:
							row.story_id ??
							(typeof parsed.storyId === "string" ? parsed.storyId : null),
						createdAtMs: tsMs,
					});
				}
			}
		}

		// 3. 兼容存量/直写 background_jobs（下推时间窗口并通过 NOT EXISTS 跳过已入主账本的任务行）
		const bgRows = this.db
			.prepare(
				`SELECT id, story_id, kind, COALESCE(finished_at, started_at, created_at) AS ts,
					llm_calls, llm_tokens
				FROM background_jobs
				WHERE (llm_calls > 0 OR llm_tokens > 0)
					AND COALESCE(finished_at, started_at, created_at) >= ?
					AND NOT EXISTS (
						SELECT 1 FROM llm_usage_events e
						WHERE e.background_job_id = background_jobs.id
					)`,
			)
			.all(sinceLowerBound) as LegacyBackgroundRow[];

		for (const row of bgRows) {
			if (recordedBgJobIds.has(row.id)) continue;
			const tsMs = normalizeUsageTimestampMs(row.ts);
			if (tsMs === null || tsMs < sinceMs) continue;
			const calls = Math.max(0, Number(row.llm_calls) || 0);
			const tokens = Math.max(0, Number(row.llm_tokens) || 0);
			if (calls === 0 && tokens === 0) continue;
			const dayKey = new Date(tsMs).toISOString().slice(0, 10);
			samples.push({
				dayKey,
				role: resolveBackgroundJobRole(row.kind),
				mode: null,
				model: null,
				channel: null,
				calls,
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: tokens,
				cachedTokens: null,
				firstTokenMs: null,
				durationMs: null,
				storyId: row.story_id,
				createdAtMs: tsMs,
			});
		}

		// 4. 兼容存量助手消息用量（下推时间窗口并通过 NOT EXISTS 跳过已入主账本记录）
		const assistantRows = this.db
			.prepare(
				`SELECT m.conversation_id, m.ordinal, m.usage, m.created_at,
					c.model_alias, c.story_id
				FROM assistant_messages m
				LEFT JOIN assistant_conversations c ON c.id = m.conversation_id
				WHERE m.role = 'assistant'
					AND m.usage IS NOT NULL
					AND m.created_at >= ?
					AND NOT EXISTS (
						SELECT 1 FROM llm_usage_events e
						WHERE e.source_ref = 'assistant_msg:' || m.conversation_id || ':' || m.ordinal
					)`,
			)
			.all(sinceLowerBound) as LegacyAssistantMsgRow[];

		for (const row of assistantRows) {
			if (
				recordedSourceRefs.has(
					`assistant_msg:${row.conversation_id}:${row.ordinal}`,
				)
			) {
				continue;
			}
			const tsMs = normalizeUsageTimestampMs(row.created_at);
			if (tsMs === null || tsMs < sinceMs) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(row.usage);
			} catch {
				continue;
			}
			if (!isJsonObject(parsed)) continue;
			const resolved = resolveLlmUsageTokens({
				promptTokens: nonNegInt(parsed.promptTokens),
				completionTokens: nonNegInt(parsed.completionTokens),
				totalTokens: nonNegInt(parsed.totalTokens),
				cachedTokens: nonNegInt(parsed.cachedTokens),
			});
			if (resolved.totalTokens === 0) continue;
			const dayKey = new Date(tsMs).toISOString().slice(0, 10);
			samples.push({
				dayKey,
				role: "assistant",
				mode: null,
				model:
					row.model_alias !== null && row.model_alias.trim().length > 0
						? row.model_alias.trim()
						: "assistant",
				channel: null,
				calls: 1,
				promptTokens: resolved.promptTokens,
				completionTokens: resolved.completionTokens,
				totalTokens: resolved.totalTokens,
				cachedTokens: resolved.cachedTokens,
				firstTokenMs: null,
				durationMs: null,
				storyId: row.story_id ?? `assistant:${row.conversation_id}`,
				createdAtMs: tsMs,
			});
		}

		const storyIdFilter =
			typeof options.storyId === "string" && options.storyId.length > 0
				? options.storyId
				: undefined;
		const scopedSamples =
			storyIdFilter === undefined
				? samples
				: samples.filter((sample) => sample.storyId === storyIdFilter);
		return aggregateUsageSamples(scopedSamples, { days, since, generatedAt });
	}
}

interface StoryNodeParentRow {
	readonly id: string;
	readonly parent_id: string | null;
}

interface StoryTraceCacheRow {
	readonly node_id: string;
	readonly created_at: string;
	readonly trace: string;
}

interface StoryUsageCacheEventRow {
	readonly id: number;
	readonly created_at: string;
	readonly role: string;
	readonly prompt_tokens: number;
	readonly cached_tokens: number | null;
	readonly source_ref: string | null;
	readonly bj_story_id: string | null;
	readonly bj_node_id: string | null;
	readonly trace_node_id: string | null;
	readonly plan_node_id: string | null;
}

function buildStoryFloorLookup(
	db: SqliteExtensionPort,
	storyId: string,
): (nodeId: string | null) => number | null {
	const rows = db
		.prepare("SELECT id, parent_id FROM nodes WHERE story_id = ?")
		.all(storyId) as StoryNodeParentRow[];
	const parentById = new Map<string, string | null>();
	for (const row of rows) parentById.set(row.id, row.parent_id);
	const floorById = new Map<string, number>();

	return (nodeId: string | null): number | null => {
		if (nodeId === null) return null;
		const cached = floorById.get(nodeId);
		if (cached !== undefined) return cached;
		if (!parentById.has(nodeId)) return null;
		const chain: string[] = [];
		const seen = new Set<string>();
		let cur: string | null = nodeId;
		while (cur !== null && !seen.has(cur) && !floorById.has(cur)) {
			seen.add(cur);
			chain.push(cur);
			cur = parentById.get(cur) ?? null;
		}
		let depth = cur !== null ? (floorById.get(cur) ?? 0) : 0;
		for (let i = chain.length - 1; i >= 0; i -= 1) {
			const id = chain[i];
			if (id === undefined) continue;
			depth += 1;
			floorById.set(id, depth);
		}
		return floorById.get(nodeId) ?? null;
	};
}

/**
 * 查询单个故事的提示词缓存观测轨迹（零 Schema 迁移，融合 `traces` 与 `llm_usage_events`）：
 * 返回近 N 轮主写手与后台调用的缓存命中/前缀稳定轨迹、累计节省输入 Token 与断缓存原因 Top 3。
 */
export function readStoryCacheHistory(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	options: QueryStoryCacheHistoryOptions = {},
): CoreStoryCacheHistoryView {
	const db = store.extensionDb;
	const resolveFloor = buildStoryFloorLookup(db, storyId);
	const traceSamplesByNodeId = new Map<string, NormalizedStoryCacheSample>();

	const traceRows = db
		.prepare(
			`SELECT node_id, created_at, trace
			FROM traces
			WHERE story_id = ?
			ORDER BY created_at ASC`,
		)
		.all(storyId) as StoryTraceCacheRow[];

	for (const row of traceRows) {
		const tsMs = normalizeUsageTimestampMs(row.created_at);
		if (tsMs === null) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(row.trace);
		} catch {
			continue;
		}
		if (!isJsonObject(parsed)) continue;
		const llm = isJsonObject(parsed.llm) ? parsed.llm : null;
		const usage = llm && isJsonObject(llm.usage) ? llm.usage : null;
		const cache = isJsonObject(parsed.cache) ? parsed.cache : null;
		const context = isJsonObject(parsed.context) ? parsed.context : null;
		const promptTokens =
			nonNegInt(cache?.promptTokens) ??
			nonNegInt(usage?.promptTokens) ??
			nonNegInt(context?.totalTokens) ??
			nonNegInt(context?.used) ??
			0;
		const cachedTokens =
			nonNegInt(cache?.hitTokens) ?? nonNegInt(usage?.cachedTokens);
		const cacheHitRate = nonNegNumber(cache?.cachedTokensRate);
		const prefixStabilityRate = nonNegNumber(cache?.prefixStabilityRate);
		const rebuildReason =
			typeof cache?.prefixRebuildReason === "string" &&
			cache.prefixRebuildReason.trim().length > 0
				? cache.prefixRebuildReason.trim()
				: null;
		const degradationReason =
			typeof cache?.degradationReason === "string" &&
			cache.degradationReason.trim().length > 0
				? cache.degradationReason.trim()
				: null;
		const degraded = cache?.degraded === true;

		traceSamplesByNodeId.set(row.node_id, {
			id: `trace:${row.node_id}`,
			nodeId: row.node_id,
			floorNo: resolveFloor(row.node_id),
			createdAt: formatUsageIsoTimestamp(row.created_at),
			createdAtMs: tsMs,
			role: "writer",
			promptTokens,
			cachedTokens,
			cacheHitRate,
			prefixStabilityRate,
			rebuildReason,
			degradationReason,
			degraded,
		});
	}

	const storyPrefix = `story:${encodeURIComponent(storyId)}%`;
	const eventRows = db
		.prepare(
			`SELECT e.id, e.created_at, e.role, e.prompt_tokens, e.cached_tokens, e.source_ref,
				bj.story_id AS bj_story_id,
				bj.node_id AS bj_node_id,
				n_trace.id AS trace_node_id,
				n_plan.id AS plan_node_id
			FROM llm_usage_events e
			LEFT JOIN background_jobs bj ON bj.id = e.background_job_id
			LEFT JOIN nodes n_trace
				ON e.source_ref LIKE 'trace:%'
				AND n_trace.id = substr(e.source_ref, 7)
			LEFT JOIN nodes n_plan
				ON e.source_ref LIKE 'plan_phase:%:%'
				AND n_plan.id = substr(e.source_ref, 12, instr(substr(e.source_ref, 12), ':') - 1)
			WHERE bj.story_id = ?
				OR n_trace.story_id = ?
				OR n_plan.story_id = ?
				OR e.source_ref LIKE ?
			ORDER BY e.created_at ASC, e.id ASC`,
		)
		.all(storyId, storyId, storyId, storyPrefix) as StoryUsageCacheEventRow[];

	const extraSamples: NormalizedStoryCacheSample[] = [];
	for (const row of eventRows) {
		if (
			row.bj_story_id !== storyId &&
			row.trace_node_id === null &&
			row.plan_node_id === null &&
			extractStoryIdFromSourceRef(row.source_ref) !== storyId
		) {
			continue;
		}
		if (row.trace_node_id !== null) {
			const existing = traceSamplesByNodeId.get(row.trace_node_id);
			if (existing !== undefined) {
				if (
					(existing.cachedTokens === null && row.cached_tokens !== null) ||
					(existing.promptTokens === 0 && row.prompt_tokens > 0)
				) {
					traceSamplesByNodeId.set(row.trace_node_id, {
						...existing,
						promptTokens:
							existing.promptTokens > 0
								? existing.promptTokens
								: Math.max(0, row.prompt_tokens),
						cachedTokens: existing.cachedTokens ?? row.cached_tokens,
					});
				}
				continue;
			}
		}
		const tsMs = normalizeUsageTimestampMs(row.created_at);
		if (tsMs === null) continue;
		const role: LlmUsageRole = isLlmUsageRole(row.role) ? row.role : "other";
		const nodeId =
			row.trace_node_id ?? row.plan_node_id ?? row.bj_node_id ?? null;
		extraSamples.push({
			id: `usage:${row.id}`,
			nodeId,
			floorNo: resolveFloor(nodeId),
			createdAt: formatUsageIsoTimestamp(row.created_at),
			createdAtMs: tsMs,
			role,
			promptTokens: Math.max(0, row.prompt_tokens),
			cachedTokens: row.cached_tokens,
			cacheHitRate: null,
			prefixStabilityRate: null,
			rebuildReason: null,
			degradationReason: null,
			degraded: false,
		});
	}

	return aggregateStoryCacheHistory(
		storyId,
		[...traceSamplesByNodeId.values(), ...extraSamples],
		options.limit,
	);
}
