// server 路由：全局 30 天用量统计与 I2 严格脱敏诊断包。
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import os from "node:os";
import {
	CORDIS_PLUGIN_CATALOG,
	LATEST_SCHEMA_VERSION,
	LLM_MODEL_ROLE_NAMES,
	type StoryStore,
	getCoreVersion,
	isJsonObject,
	parseChannelsConfig,
	readChannelWarnings,
	readGlobalPluginSettings,
} from "@dramaticer/core";
import type {
	DiagnosticsBundleView,
	DiagnosticsChannelTopologyItem,
	DiagnosticsChannelsSummary,
	DiagnosticsJobErrorCategory,
	DiagnosticsSandboxRejectionCategory,
	UsageStatsDayEntry,
	UsageStatsModeEntry,
	UsageStatsModelEntry,
	UsageStatsSummary,
	UsageStatsView,
	WritingMode,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import { queryInteger, requireMethod } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_USAGE_DAYS = 30;
const MAX_USAGE_DAYS = 365;

interface UsageAccumulator {
	calls: number;
	promptTokens: number;
	completionTokens: number;
	cachedTokens: number;
	cacheMeasuredPromptTokens: number;
	firstTokenSumMs: number;
	firstTokenSamples: number;
	speedTokensSum: number;
	speedSecondsSum: number;
	backgroundCalls: number;
	backgroundTokens: number;
}

function createAccumulator(): UsageAccumulator {
	return {
		calls: 0,
		promptTokens: 0,
		completionTokens: 0,
		cachedTokens: 0,
		cacheMeasuredPromptTokens: 0,
		firstTokenSumMs: 0,
		firstTokenSamples: 0,
		speedTokensSum: 0,
		speedSecondsSum: 0,
		backgroundCalls: 0,
		backgroundTokens: 0,
	};
}

function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

function finalizeMetrics(acc: UsageAccumulator): {
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
} {
	const cacheHitRate =
		acc.cacheMeasuredPromptTokens > 0
			? round4(
					Math.min(
						1,
						Math.max(0, acc.cachedTokens / acc.cacheMeasuredPromptTokens),
					),
				)
			: null;
	const avgFirstTokenMs =
		acc.firstTokenSamples > 0
			? Math.round(acc.firstTokenSumMs / acc.firstTokenSamples)
			: null;
	const avgTokensPerSec =
		acc.speedSecondsSum > 0 && acc.speedTokensSum > 0
			? round1(acc.speedTokensSum / acc.speedSecondsSum)
			: null;
	return { cacheHitRate, avgFirstTokenMs, avgTokensPerSec };
}

function toSummary(acc: UsageAccumulator): UsageStatsSummary {
	const metrics = finalizeMetrics(acc);
	return {
		calls: acc.calls,
		promptTokens: acc.promptTokens,
		completionTokens: acc.completionTokens,
		totalTokens: acc.promptTokens + acc.completionTokens,
		cachedTokens: acc.cachedTokens,
		cacheMeasuredPromptTokens: acc.cacheMeasuredPromptTokens,
		cacheHitRate: metrics.cacheHitRate,
		avgFirstTokenMs: metrics.avgFirstTokenMs,
		avgTokensPerSec: metrics.avgTokensPerSec,
		backgroundCalls: acc.backgroundCalls,
		backgroundTokens: acc.backgroundTokens,
	};
}

function nonNegativeNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;
}

function resolveTraceMode(
	trace: Readonly<Record<string, unknown>>,
): WritingMode {
	if (trace.plan !== undefined && trace.plan !== null) return "plan";
	if (trace.turnMode === "deep") return "deep";
	return "fast";
}

function recordTraceSample(
	acc: UsageAccumulator,
	sample: {
		readonly promptTokens: number;
		readonly completionTokens: number;
		readonly cachedTokens: number | null;
		readonly firstTokenMs: number | null;
		readonly durationMs: number | null;
	},
): void {
	acc.calls += 1;
	acc.promptTokens += sample.promptTokens;
	acc.completionTokens += sample.completionTokens;
	if (sample.cachedTokens !== null) {
		acc.cachedTokens += sample.cachedTokens;
		acc.cacheMeasuredPromptTokens += sample.promptTokens;
	}
	if (sample.firstTokenMs !== null) {
		acc.firstTokenSumMs += sample.firstTokenMs;
		acc.firstTokenSamples += 1;
	}
	if (
		sample.completionTokens > 0 &&
		sample.durationMs !== null &&
		sample.durationMs > 0
	) {
		const genMs =
			sample.firstTokenMs !== null && sample.durationMs > sample.firstTokenMs
				? sample.durationMs - sample.firstTokenMs
				: sample.durationMs;
		if (genMs > 0) {
			acc.speedTokensSum += sample.completionTokens;
			acc.speedSecondsSum += genMs / 1000;
		}
	}
}

interface TraceUsageRow {
	readonly created_at: string;
	readonly trace: string;
}

interface BackgroundUsageRow {
	readonly ts: string;
	readonly llm_calls: number;
	readonly llm_tokens: number;
}

/** 聚合最近 `days` 天跨故事的只读用量指标（不含任何故事标识或正文）。 */
export function computeUsageStats(
	store: StoryStore,
	days: number,
	nowMs: number,
): UsageStatsView {
	const generatedAt = new Date(nowMs).toISOString();
	const since = new Date(nowMs - days * DAY_MS).toISOString();

	const totals = createAccumulator();
	const dayMap = new Map<string, UsageAccumulator>();
	const modelMap = new Map<
		string,
		{
			readonly model: string;
			readonly channel: string | null;
			readonly acc: UsageAccumulator;
		}
	>();
	const modeMap = new Map<WritingMode, UsageAccumulator>();

	const getDayAcc = (date: string): UsageAccumulator => {
		let acc = dayMap.get(date);
		if (acc === undefined) {
			acc = createAccumulator();
			dayMap.set(date, acc);
		}
		return acc;
	};

	const getModeAcc = (mode: WritingMode): UsageAccumulator => {
		let acc = modeMap.get(mode);
		if (acc === undefined) {
			acc = createAccumulator();
			modeMap.set(mode, acc);
		}
		return acc;
	};

	const traceRows = store.extensionDb
		.prepare(
			"SELECT created_at, trace FROM traces WHERE created_at >= ? ORDER BY created_at ASC",
		)
		.all(since) as TraceUsageRow[];

	for (const row of traceRows) {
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
		const timing = isJsonObject(parsed.timing) ? parsed.timing : null;

		const model =
			llm && typeof llm.model === "string" && llm.model.trim().length > 0
				? llm.model.trim()
				: "unknown";
		const channel =
			llm && typeof llm.channel === "string" && llm.channel.trim().length > 0
				? llm.channel.trim()
				: null;
		const mode = resolveTraceMode(parsed);

		const promptTokens = nonNegativeNumber(usage?.promptTokens) ?? 0;
		const completionTokens = nonNegativeNumber(usage?.completionTokens) ?? 0;
		const cachedFromCache = nonNegativeNumber(cache?.hitTokens);
		const cachedFromUsage = nonNegativeNumber(usage?.cachedTokens);
		const cachedTokens = cachedFromCache ?? cachedFromUsage;
		const firstTokenMs = nonNegativeNumber(timing?.firstTokenMs);
		const durationMs = nonNegativeNumber(timing?.durationMs);

		const sample = {
			promptTokens,
			completionTokens,
			cachedTokens,
			firstTokenMs,
			durationMs,
		};

		const dayKey = row.created_at.slice(0, 10);
		recordTraceSample(totals, sample);
		recordTraceSample(getDayAcc(dayKey), sample);
		recordTraceSample(getModeAcc(mode), sample);

		const modelKey = `${model}\u0000${channel ?? ""}`;
		let modelBucket = modelMap.get(modelKey);
		if (modelBucket === undefined) {
			modelBucket = { model, channel, acc: createAccumulator() };
			modelMap.set(modelKey, modelBucket);
		}
		recordTraceSample(modelBucket.acc, sample);
	}

	const bgRows = store.extensionDb
		.prepare(
			`SELECT COALESCE(finished_at, created_at) AS ts, llm_calls, llm_tokens
			FROM background_jobs
			WHERE COALESCE(finished_at, created_at) >= ?
				AND (llm_calls > 0 OR llm_tokens > 0)`,
		)
		.all(since) as BackgroundUsageRow[];

	for (const row of bgRows) {
		const calls = Math.max(0, Number(row.llm_calls) || 0);
		const tokens = Math.max(0, Number(row.llm_tokens) || 0);
		if (calls === 0 && tokens === 0) continue;
		totals.backgroundCalls += calls;
		totals.backgroundTokens += tokens;
		const dayKey = String(row.ts).slice(0, 10);
		if (/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
			const dayAcc = getDayAcc(dayKey);
			dayAcc.backgroundCalls += calls;
			dayAcc.backgroundTokens += tokens;
		}
	}

	const byDay: UsageStatsDayEntry[] = [...dayMap.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([date, acc]) => {
			const metrics = finalizeMetrics(acc);
			return {
				date,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
				backgroundCalls: acc.backgroundCalls,
				backgroundTokens: acc.backgroundTokens,
			};
		});

	const byModel: UsageStatsModelEntry[] = [...modelMap.values()]
		.sort((left, right) => {
			const tokenDiff =
				right.acc.promptTokens +
				right.acc.completionTokens -
				(left.acc.promptTokens + left.acc.completionTokens);
			if (tokenDiff !== 0) return tokenDiff;
			return right.acc.calls - left.acc.calls;
		})
		.map(({ model, channel, acc }) => {
			const metrics = finalizeMetrics(acc);
			return {
				model,
				channel,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
			};
		});

	const modeOrder: readonly WritingMode[] = ["fast", "plan", "deep"];
	const byMode: UsageStatsModeEntry[] = modeOrder
		.filter((mode) => modeMap.has(mode))
		.map((mode) => {
			const acc = modeMap.get(mode) ?? createAccumulator();
			const metrics = finalizeMetrics(acc);
			return {
				mode,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
			};
		});

	return {
		days,
		since,
		generatedAt,
		totals: toSummary(totals),
		byDay,
		byModel,
		byMode,
	};
}

/** 剥离任何可能残留在自由文本中的绝对路径、API 密钥样式或含参 URL，守牢 I2。 */
export function sanitizeDiagnosticsText(input: string): string {
	return input
		.replace(/[A-Za-z]:[\\/][^\s"'`,;)\]}]+/g, "<path>")
		.replace(/\\\\[^\s"'`,;)\]}]+/g, "<unc-path>")
		.replace(
			/(?:^|[\s"'`(])\/(?:Users|home|root|var|tmp|opt|etc|private|Volumes)\/[^\s"'`,;)\]}]+/g,
			" <path>",
		)
		.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1<redacted>")
		.replace(
			/\b(sk-[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,})\b/g,
			"<redacted>",
		)
		.replace(
			/([?&](?:key|api_key|apikey|token|secret|password|auth)=)[^&\s"'`]+/gi,
			"$1<redacted>",
		)
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 240);
}

/** 将任意后台任务原始错误归类为封闭枚举值，防止错误文本回显故事正文、角色名或本地路径（I2）。 */
export function classifyBackgroundErrorType(rawError: string): string {
	const text = rawError.toLowerCase();
	if (/timeout|timed out|etimedout|超时/.test(text)) return "timeout";
	if (/\b429\b|rate.?limit|quota|too many requests|限流|配额/.test(text)) {
		return "rate_limit";
	}
	if (
		/\b401\b|\b403\b|unauthorized|forbidden|invalid.?api.?key|密钥|鉴权|认证/.test(
			text,
		)
	) {
		return "auth_error";
	}
	if (
		/\b50[0-4]\b|bad gateway|service unavailable|internal server/.test(text)
	) {
		return "http_5xx";
	}
	if (/\b40[04]\b|\b422\b|bad request/.test(text)) return "http_4xx";
	if (
		/econnrefused|econnreset|enotfound|fetch failed|socket|network|网络|连接失败/.test(
			text,
		)
	) {
		return "network_error";
	}
	if (/json|unexpected token|parse|解析/.test(text)) return "json_parse";
	if (/schema|validat|校验|不合法|缺少/.test(text)) return "schema_validation";
	if (/abort|cancel|中止|取消/.test(text)) return "aborted";
	return "other";
}

/** 将沙箱拒绝原因归类为封闭类别，绝不输出目标 URL 细项或卡片名（I2）。 */
export function classifySandboxRejectionReason(rawReason: string): string {
	const text = rawReason.toLowerCase();
	if (/私网|内网|环回|private|loopback|ssrf|local/.test(text)) {
		return "private_network_blocked";
	}
	if (/允许名单|白名单|allowlist|domain|域名|csp|network/.test(text)) {
		return "domain_not_allowed";
	}
	if (/权限|授权|capability|permission|未声明|拒绝/.test(text)) {
		return "capability_not_granted";
	}
	if (/配额|quota|上限|大小/.test(text)) return "quota_exceeded";
	if (/超时|timeout/.test(text)) return "timeout";
	if (/参数|格式|非法|invalid/.test(text)) return "invalid_request";
	return "other";
}

function extractSafeHost(baseUrl: string | undefined): string | null {
	if (!baseUrl || baseUrl.trim().length === 0) return null;
	try {
		const parsed = new URL(baseUrl);
		// 只返回主机名与端口，严格剔除 userinfo、路径与查询参数。
		return parsed.host || null;
	} catch {
		return null;
	}
}

async function readSanitizedChannelsSummary(
	options: ApiRouteOptions,
): Promise<DiagnosticsChannelsSummary> {
	const emptyRoles = Object.fromEntries(
		LLM_MODEL_ROLE_NAMES.map((role) => [role, null]),
	);
	if (options.channelsPath === null) {
		return {
			configured: false,
			configError: null,
			channelCount: 0,
			modelCount: 0,
			embeddingCount: 0,
			channels: [],
			roles: emptyRoles,
			warningsCount: 0,
		};
	}
	let text: string;
	try {
		text = await readFile(options.channelsPath, "utf8");
	} catch (error) {
		const code =
			error instanceof Error && "code" in error
				? (error as NodeJS.ErrnoException).code
				: undefined;
		if (code === "ENOENT") {
			return {
				configured: false,
				configError: null,
				channelCount: 0,
				modelCount: 0,
				embeddingCount: 0,
				channels: [],
				roles: emptyRoles,
				warningsCount: 0,
			};
		}
		return {
			configured: false,
			configError: sanitizeDiagnosticsText(
				error instanceof Error ? error.message : String(error),
			),
			channelCount: 0,
			modelCount: 0,
			embeddingCount: 0,
			channels: [],
			roles: emptyRoles,
			warningsCount: 0,
		};
	}

	if (text.trim().length === 0) {
		return {
			configured: false,
			configError: null,
			channelCount: 0,
			modelCount: 0,
			embeddingCount: 0,
			channels: [],
			roles: emptyRoles,
			warningsCount: 0,
		};
	}

	try {
		// 使用脱敏文件名标签解析，防止异常文本携带宿主机绝对路径。
		const config = parseChannelsConfig(
			text,
			options.channelsEnv,
			"<channels.yaml>",
		);
		const channels: DiagnosticsChannelTopologyItem[] = [];
		for (const [id, cfg] of config.channels.entries()) {
			channels.push({
				id,
				api: cfg.api,
				host: extractSafeHost(cfg.baseUrl),
				apiKeyConfigured:
					typeof cfg.apiKey === "string" && cfg.apiKey.trim().length > 0,
				timeoutMs: cfg.timeoutMs,
				maxRetries: cfg.maxRetries,
			});
		}
		const roles: Record<string, string | null> = {};
		for (const role of LLM_MODEL_ROLE_NAMES) {
			roles[role] = config.roles.get(role) ?? null;
		}
		return {
			configured: channels.length > 0,
			configError: null,
			channelCount: config.channels.size,
			modelCount: config.models.size,
			embeddingCount: config.embeddings.size,
			channels,
			roles,
			warningsCount: readChannelWarnings(config).length,
		};
	} catch (error) {
		return {
			configured: false,
			configError: sanitizeDiagnosticsText(
				error instanceof Error ? error.message : String(error),
			),
			channelCount: 0,
			modelCount: 0,
			embeddingCount: 0,
			channels: [],
			roles: emptyRoles,
			warningsCount: 0,
		};
	}
}

function readGlobalSwitches(store: StoryStore): Record<string, boolean> {
	const overrides = readGlobalPluginSettings(store);
	const switches: Record<string, boolean> = {};
	for (const descriptor of CORDIS_PLUGIN_CATALOG) {
		if (descriptor.scope !== "global") continue;
		switches[descriptor.id] = Object.hasOwn(overrides, descriptor.id)
			? overrides[descriptor.id] === true
			: descriptor.defaultEnabled;
	}
	return switches;
}

/** 生成严格遵循 I2 脱敏约定的诊断包视图。 */
export async function buildDiagnosticsBundle(
	options: ApiRouteOptions,
): Promise<DiagnosticsBundleView> {
	const nowMs = options.now?.() ?? Date.now();
	const generatedAt = new Date(nowMs).toISOString();
	const db = options.store.extensionDb;

	const storyCounts = db
		.prepare(
			`SELECT
				SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END) AS active_count,
				SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived_count
			FROM stories`,
		)
		.get() as
		| {
				readonly active_count: number | null;
				readonly archived_count: number | null;
		  }
		| undefined;
	const nodeCountRow = db
		.prepare("SELECT COUNT(*) AS count FROM nodes")
		.get() as { readonly count: number } | undefined;
	const traceCountRow = db
		.prepare("SELECT COUNT(*) AS count FROM traces")
		.get() as { readonly count: number } | undefined;

	const jobCountRows = db
		.prepare(
			"SELECT status, COUNT(*) AS count FROM background_jobs GROUP BY status",
		)
		.all() as { readonly status: string; readonly count: number }[];
	const jobCounts: Record<string, number> = {
		pending: 0,
		running: 0,
		done: 0,
		failed: 0,
		discarded: 0,
		stale: 0,
	};
	for (const row of jobCountRows) {
		jobCounts[row.status] = Number(row.count) || 0;
	}

	const jobErrorRows = db
		.prepare(
			`SELECT kind, last_error, COALESCE(finished_at, started_at, created_at) AS ts
			FROM background_jobs
			WHERE last_error IS NOT NULL AND last_error <> ''
			ORDER BY id DESC
			LIMIT 200`,
		)
		.all() as {
		readonly kind: string;
		readonly last_error: string;
		readonly ts: string;
	}[];

	const errorBuckets = new Map<
		string,
		{
			readonly kind: string;
			readonly errorType: string;
			count: number;
			lastOccurredAt: string;
		}
	>();
	for (const row of jobErrorRows) {
		const errorType = classifyBackgroundErrorType(row.last_error);
		const key = `${row.kind}\u0000${errorType}`;
		const existing = errorBuckets.get(key);
		if (existing === undefined) {
			errorBuckets.set(key, {
				kind: row.kind,
				errorType,
				count: 1,
				lastOccurredAt: row.ts,
			});
		} else {
			existing.count += 1;
			if (row.ts > existing.lastOccurredAt) {
				existing.lastOccurredAt = row.ts;
			}
		}
	}
	const recentErrorCategories: DiagnosticsJobErrorCategory[] = [
		...errorBuckets.values(),
	]
		.sort(
			(a, b) =>
				b.count - a.count || b.lastOccurredAt.localeCompare(a.lastOccurredAt),
		)
		.slice(0, 30);

	const rejRows = db
		.prepare(
			"SELECT kind, reason, COUNT(*) AS count FROM sandbox_rejections GROUP BY kind, reason",
		)
		.all() as {
		readonly kind: string;
		readonly reason: string;
		readonly count: number;
	}[];
	let rejTotal = 0;
	const rejByKind: Record<string, number> = {};
	const rejReasonMap = new Map<
		string,
		{ readonly kind: string; readonly reasonCategory: string; count: number }
	>();
	for (const row of rejRows) {
		const count = Number(row.count) || 0;
		rejTotal += count;
		rejByKind[row.kind] = (rejByKind[row.kind] ?? 0) + count;
		const reasonCategory = classifySandboxRejectionReason(row.reason);
		const key = `${row.kind}\u0000${reasonCategory}`;
		const existing = rejReasonMap.get(key);
		if (existing === undefined) {
			rejReasonMap.set(key, { kind: row.kind, reasonCategory, count });
		} else {
			existing.count += count;
		}
	}
	const rejByReason: DiagnosticsSandboxRejectionCategory[] = [
		...rejReasonMap.values(),
	].sort((a, b) => b.count - a.count);

	const mem = process.memoryUsage();
	const usage30d = computeUsageStats(options.store, DEFAULT_USAGE_DAYS, nowMs);
	const channels = await readSanitizedChannelsSummary(options);

	return {
		format: "dramaticer-diagnostics-bundle",
		bundleVersion: 1,
		generatedAt,
		sanitized: true,
		app: {
			version: getCoreVersion(),
			schemaVersion: options.store.getSchemaVersion(),
			latestSchemaVersion: LATEST_SCHEMA_VERSION,
		},
		runtime: {
			nodeVersion: process.version,
			platform: process.platform,
			arch: process.arch,
			osRelease: os.release(),
			uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
			memoryRssMb: round1(mem.rss / (1024 * 1024)),
			memoryHeapUsedMb: round1(mem.heapUsed / (1024 * 1024)),
		},
		database: {
			storyCount: Number(storyCounts?.active_count ?? 0),
			archivedStoryCount: Number(storyCounts?.archived_count ?? 0),
			nodeCount: Number(nodeCountRow?.count ?? 0),
			traceCount: Number(traceCountRow?.count ?? 0),
		},
		channels,
		plugins: {
			globalSwitches: readGlobalSwitches(options.store),
		},
		backgroundJobs: {
			counts: jobCounts,
			recentErrorCategories,
		},
		sandboxRejections: {
			total: rejTotal,
			byKind: rejByKind,
			byReason: rejByReason,
		},
		usageSummary30d: usage30d.totals,
	};
}

/**
 * 挂载统计与脱敏诊断路由：
 * - `GET /api/stats/usage?days=30`
 * - `GET /api/diagnostics/bundle`
 */
export async function handleDiagnosticsRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const [first, second] = parts;
	if (first === "stats" && second === "usage" && parts.length === 2) {
		requireMethod(method, ["GET"]);
		const days =
			queryInteger(url, "days", 1, MAX_USAGE_DAYS) ?? DEFAULT_USAGE_DAYS;
		const nowMs = options.now?.() ?? Date.now();
		const view: UsageStatsView = computeUsageStats(options.store, days, nowMs);
		sendJson(res, 200, view);
		return true;
	}
	if (first === "diagnostics" && second === "bundle" && parts.length === 2) {
		requireMethod(method, ["GET"]);
		const bundle: DiagnosticsBundleView = await buildDiagnosticsBundle(options);
		if (
			url.searchParams.get("download") === "1" ||
			url.searchParams.get("download") === "true"
		) {
			const stamp = bundle.generatedAt.slice(0, 10).replace(/-/g, "");
			const payload = Buffer.from(
				`${JSON.stringify(bundle, null, 2)}\n`,
				"utf8",
			);
			res.writeHead(200, {
				"Content-Type": "application/json; charset=utf-8",
				"Content-Length": payload.length,
				"Content-Disposition": `attachment; filename="dramaticer-diagnostics-${stamp}.json"`,
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			});
			res.end(payload);
			return true;
		}
		sendJson(res, 200, bundle);
		return true;
	}
	return false;
}
