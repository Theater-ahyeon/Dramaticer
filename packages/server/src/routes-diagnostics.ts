// server 路由：全局 30 天用量统计、I2 严格脱敏诊断包与故事级三层兼容诊断。
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import {
	CORDIS_PLUGIN_CATALOG,
	LATEST_SCHEMA_VERSION,
	LLM_MODEL_ROLE_NAMES,
	type StoryStore,
	getCoreVersion,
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
	DiagnosticsTraceSummaryItem,
	StoryCompatDiagnosticView,
	UsageStatsView,
} from "@dramaticer/protocol";
import {
	buildStoryCompatDiagnosticView,
	isStoryCompatProfileId,
	toCordisProfileId,
} from "./diagnostics-compat-tier.js";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { updateStoryPluginScopeWithSafeMode } from "./story-plugin-scope.js";

export const DEFAULT_USAGE_DAYS = 30;
export const MAX_USAGE_DAYS = 365;

function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

/** 聚合最近 `days` 天只读用量指标；传入 `storyId` 时只统计能归属到该故事的调用（归属不到的不计入）。 */
export function computeUsageStats(
	store: StoryStore,
	days: number,
	nowMs: number,
	storyId?: string,
): UsageStatsView {
	return store.queryUsageStats(
		storyId === undefined ? { days, nowMs } : { days, nowMs, storyId },
	);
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
		.replace(
			/(?:^|[\s"'`(=:])(?:\.{0,2}[\\/])?eval-private(?:[\\/][^\s"'`,;)\]}]+)?/gi,
			" <redacted>",
		)
		.replace(
			/(?:^|[\s"'`(=:])(?:\.{0,2}[\\/])?data[\\/][^\s"'`,;)\]}]+/gi,
			" <redacted>",
		)
		.replace(
			/(?:^|[\s"'`(=:])(?:[^\s"'`,;)\]}]*[\\/])?\.env(?:\.[A-Za-z0-9._-]+)?(?=$|[\s"'`,;)\]}])/gi,
			" <redacted>",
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
	const emptySummary = (
		configError: string | null = null,
	): DiagnosticsChannelsSummary => ({
		configured: false,
		configError,
		channelCount: 0,
		modelCount: 0,
		embeddingCount: 0,
		channels: [],
		roles: emptyRoles,
		warningsCount: 0,
	});
	if (options.channelsPath === null) return emptySummary();
	let text: string;
	try {
		text = await readFile(options.channelsPath, "utf8");
	} catch (error) {
		const code =
			error instanceof Error && "code" in error
				? (error as NodeJS.ErrnoException).code
				: undefined;
		if (code === "ENOENT") return emptySummary();
		return emptySummary(
			sanitizeDiagnosticsText(
				error instanceof Error ? error.message : String(error),
			),
		);
	}
	if (text.trim().length === 0) return emptySummary();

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
		return emptySummary(
			sanitizeDiagnosticsText(
				error instanceof Error ? error.message : String(error),
			),
		);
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
	const globalSwitches = readGlobalSwitches(options.store);
	const installedPluginRows = db
		.prepare("SELECT name FROM plugin_installations ORDER BY name ASC")
		.all() as { readonly name: string }[];
	const activePluginIds = [
		...new Set([
			...Object.entries(globalSwitches)
				.filter(([, enabled]) => enabled)
				.map(([id]) => id),
			...installedPluginRows.map((row) => row.name),
		]),
	].sort();

	const recentTraceRows = db
		.prepare(
			"SELECT trace, created_at FROM traces ORDER BY created_at DESC LIMIT 20",
		)
		.all() as { readonly trace: string; readonly created_at: string }[];
	const recentTraceSummaries: DiagnosticsTraceSummaryItem[] = [];
	const asRec = (v: unknown): Record<string, unknown> | null =>
		typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
	for (const row of recentTraceRows) {
		try {
			const parsed = JSON.parse(row.trace) as Record<string, unknown>;
			const context = asRec(parsed.context);
			const llm = asRec(parsed.llm);
			const usage = llm ? asRec(llm.usage) : null;
			const timing = asRec(parsed.timing);
			const cache = asRec(parsed.cache);
			recentTraceSummaries.push({
				createdAt: row.created_at,
				turnMode:
					typeof parsed.turnMode === "string" ? parsed.turnMode : "unknown",
				profile:
					typeof parsed.profile === "string" ? parsed.profile : "unknown",
				totalTokens:
					typeof context?.totalTokens === "number"
						? context.totalTokens
						: typeof usage?.totalTokens === "number"
							? usage.totalTokens
							: 0,
				cachedTokens:
					typeof usage?.cachedTokens === "number" ? usage.cachedTokens : null,
				durationMs:
					typeof timing?.durationMs === "number" ? timing.durationMs : null,
				degraded: cache?.degraded === true,
			});
		} catch {
			// 忽略损坏的 Trace JSON。
		}
	}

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
		healthCounts: {
			pending: jobCounts.pending ?? 0,
			running: jobCounts.running ?? 0,
			done: jobCounts.done ?? 0,
			failed: jobCounts.failed ?? 0,
			discarded: jobCounts.discarded ?? 0,
			stale: jobCounts.stale ?? 0,
			sandboxRejectionsTotal: rejTotal,
		},
		recentTraceSummaries,
		channels,
		plugins: {
			globalSwitches,
			activePluginIds,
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
 * 挂载统计、脱敏诊断与故事级三层兼容诊断路由：
 * - `GET /api/stats/usage?days=30`
 * - `GET /api/diagnostics/bundle`
 * - `GET /api/stories/:id/diagnostics`
 * - `PUT /api/stories/:id/diagnostics/profile`
 */
async function sendStoryCompatView(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	const ch = await readSanitizedChannelsSummary(options);
	const nowMs = options.now?.() ?? Date.now();
	const view: StoryCompatDiagnosticView = buildStoryCompatDiagnosticView({
		store: options.store,
		extensions: options.extensions,
		storyId,
		channelsConfigured: ch.configured && ch.modelCount > 0,
		nowIso: new Date(nowMs).toISOString(),
	});
	sendJson(res, 200, view);
}

/**
 * 挂载统计、脱敏诊断与故事级三层兼容诊断路由：
 * - `GET /api/stats/usage?days=30`
 * - `GET /api/diagnostics/bundle`
 * - `GET /api/stories/:id/diagnostics`
 * - `PUT /api/stories/:id/diagnostics/profile`
 */
export async function handleDiagnosticsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const [first, second, third, fourth] = parts;
	if (first === "stories" && second !== undefined && third === "diagnostics") {
		if (parts.length === 3) {
			requireMethod(method, ["GET"]);
			requireStory(options.store, second);
			await sendStoryCompatView(res, options, second);
			return true;
		}
		if (parts.length === 4 && fourth === "profile") {
			requireMethod(method, ["PUT"]);
			requireStory(options.store, second);
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(body, ["profileId"]);
			if (!isStoryCompatProfileId(body.profileId)) {
				throw fieldError("profileId", "profileId 必须是有效的兼容档位");
			}
			const switched = updateStoryPluginScopeWithSafeMode(
				options.store,
				second,
				{ profileId: toCordisProfileId(body.profileId) },
				options.log,
			);
			if (!switched.ok) {
				throw new HttpError(409, "conflict", "运行档位切换发生插件冲突");
			}
			await options.scopeManager?.disposeStory(second);
			await options.runtime?.disposeStory(second);
			options.eventHub?.publish("story.updated", {
				storyId: second,
				detail: { reason: "plugins", profileId: body.profileId },
			});
			await sendStoryCompatView(res, options, second);
			return true;
		}
	}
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
