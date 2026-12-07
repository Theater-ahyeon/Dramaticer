import type {
	DiagnosticsBundleView,
	UsageStatsRole,
	UsageStatsView,
	WritingMode,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useState } from "react";
import { HttpTransport } from "../api/http";
import { CacheSparkline, type CacheSparklinePoint } from "./CacheSparkline";
import { downloadTextFile } from "./story-export";
import { Seg, type SegOption, errorText, formatTokens, useToast } from "./ui";

const diagnosticsTransport = new HttpTransport();

type UsageRangeKey = "7" | "30" | "90";

const RANGE_OPTIONS: readonly SegOption<UsageRangeKey>[] = [
	{ v: "7", label: "近 7 天" },
	{ v: "30", label: "近 30 天" },
	{ v: "90", label: "近 90 天" },
];

const WRITING_MODE_LABELS: Readonly<Record<WritingMode, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

const USAGE_ROLE_LABELS: Readonly<Record<UsageStatsRole, string>> = {
	writer: "正文",
	settler: "记忆整理",
	planner: "规划",
	assistant: "助手",
	other: "其他",
};

function formatPercent(rate: number | null): string {
	if (rate === null) return "—";
	return `${Math.round(rate * 1000) / 10}%`;
}

function formatLatency(ms: number | null): string {
	if (ms === null) return "—";
	return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function formatSpeed(tokPerSec: number | null): string {
	if (tokPerSec === null) return "—";
	return `${tokPerSec.toFixed(1)} tok/s`;
}

export interface UsageDiagnosticsCardProps {
	readonly transport?: HttpTransport;
	readonly initialStats?: UsageStatsView | null;
}

/**
 * 独立懒加载的用量统计与脱敏诊断包卡片（可挂载至全局设置或检视器）。
 * 严守 I2：仅展示聚合统计与脱敏诊断摘要，不展示或导出任何故事正文、角色名或凭据。
 */
export function UsageDiagnosticsCard({
	transport = diagnosticsTransport,
	initialStats = null,
}: UsageDiagnosticsCardProps = {}) {
	const toast = useToast();
	const [range, setRange] = useState<UsageRangeKey>("30");
	const [stats, setStats] = useState<UsageStatsView | null>(initialStats);
	const [loading, setLoading] = useState(initialStats === null);
	const [error, setError] = useState<string | null>(null);
	const [exporting, setExporting] = useState(false);
	const [previewOpen, setPreviewOpen] = useState(false);
	const [bundlePreview, setBundlePreview] =
		useState<DiagnosticsBundleView | null>(null);
	const [previewLoading, setPreviewLoading] = useState(false);

	const loadStats = useCallback(
		async (daysText: UsageRangeKey) => {
			setLoading(true);
			setError(null);
			try {
				const view = await transport.json<UsageStatsView>(
					"GET",
					`/api/stats/usage?days=${daysText}`,
				);
				setStats(view);
			} catch (value) {
				setError(errorText(value));
			} finally {
				setLoading(false);
			}
		},
		[transport],
	);

	useEffect(() => {
		void loadStats(range);
	}, [loadStats, range]);

	async function handleExportBundle() {
		setExporting(true);
		setError(null);
		try {
			const bundle = await transport.json<DiagnosticsBundleView>(
				"GET",
				"/api/diagnostics/bundle",
			);
			setBundlePreview(bundle);
			const stamp = bundle.generatedAt.slice(0, 10).replace(/-/g, "");
			downloadTextFile(
				`dramaticer-diagnostics-${stamp}.json`,
				`${JSON.stringify(bundle, null, 2)}\n`,
				"application/json;charset=utf-8",
			);
			toast("已导出脱敏诊断包");
		} catch (value) {
			setError(errorText(value));
		} finally {
			setExporting(false);
		}
	}

	async function handleTogglePreview() {
		if (previewOpen) {
			setPreviewOpen(false);
			return;
		}
		setPreviewOpen(true);
		if (bundlePreview !== null) return;
		setPreviewLoading(true);
		try {
			const bundle = await transport.json<DiagnosticsBundleView>(
				"GET",
				"/api/diagnostics/bundle",
			);
			setBundlePreview(bundle);
		} catch (value) {
			setError(errorText(value));
		} finally {
			setPreviewLoading(false);
		}
	}

	const maxModelTokens = Math.max(
		1,
		...(stats?.byModel.map((m) => m.promptTokens + m.completionTokens) ?? [1]),
	);
	const maxDayTokens = Math.max(
		1,
		...(stats?.byDay.map(
			(d) =>
				d.promptTokens +
				d.completionTokens +
				d.backgroundTokens +
				d.assistantTokens,
		) ?? [1]),
	);
	const cacheTrendPoints: readonly CacheSparklinePoint[] = (
		stats?.byDay.slice(-14) ?? []
	).map((day) => ({
		id: day.date,
		label: day.date.slice(5),
		value: day.cacheHitRate,
		detail: `命中 ${formatTokens(day.cachedTokens)} / 实测输入 ${formatTokens(day.measuredPromptTokens)}`,
		highlightBreak:
			day.cacheHitRate !== null &&
			day.cacheHitRate < 0.3 &&
			day.measuredPromptTokens > 0,
	}));

	return (
		<div className="card-block" data-section="usage-diagnostics">
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "12px",
					marginBottom: "8px",
				}}
			>
				<div>
					<h2 style={{ margin: 0 }}>用量统计与诊断</h2>
					<p className="muted" style={{ margin: "4px 0 0" }}>
						汇总跨故事模型调用、Token 消耗、前缀缓存命中率与平均响应速度。
					</p>
				</div>
				<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
					<Seg
						small
						label="统计时间范围"
						options={RANGE_OPTIONS}
						value={range}
						onChange={setRange}
					/>
					<button
						type="button"
						className="btn sm"
						disabled={loading}
						onClick={() => void loadStats(range)}
					>
						刷新
					</button>
				</div>
			</div>

			{error !== null ? (
				<div className="v4err" role="alert">
					<span>{error}</span>
					<button
						type="button"
						className="btn ghost sm"
						style={{ marginInlineStart: 8 }}
						disabled={loading}
						onClick={() => void loadStats(range)}
					>
						重试
					</button>
				</div>
			) : null}

			{loading && stats === null ? (
				<p className="muted">读取统计数据中…</p>
			) : stats !== null ? (
				<div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
					<div
						data-testid="usage-summary-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
							gap: "10px",
						}}
					>
						<div
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
							}}
						>
							<div className="muted" style={{ fontSize: "12px" }}>
								调用次数
							</div>
							<div style={{ fontSize: "20px", fontWeight: 600 }}>
								{stats.totalCalls}
							</div>
							<div className="muted" style={{ fontSize: "12px" }}>
								正文 {stats.totals.calls} · 后台 {stats.totals.backgroundCalls}
								{stats.totals.assistantCalls > 0
									? ` · 助手 ${stats.totals.assistantCalls}`
									: ""}
							</div>
						</div>

						<div
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
							}}
						>
							<div className="muted" style={{ fontSize: "12px" }}>
								Token 总计
							</div>
							<div style={{ fontSize: "20px", fontWeight: 600 }}>
								{formatTokens(stats.totalTokens)}
							</div>
							<div className="muted" style={{ fontSize: "12px" }}>
								输入 {formatTokens(stats.totalInputTokens)} / 输出{" "}
								{formatTokens(stats.totalOutputTokens)}
							</div>
						</div>

						<div
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
							}}
						>
							<div className="muted" style={{ fontSize: "12px" }}>
								缓存命中率
							</div>
							<div style={{ fontSize: "20px", fontWeight: 600 }}>
								{formatPercent(stats.totals.cacheHitRate)}
							</div>
							<div className="muted" style={{ fontSize: "12px" }}>
								稳态 {formatPercent(stats.totals.steadyCacheHitRate)} · 命中{" "}
								{formatTokens(stats.totals.cachedTokens)}
							</div>
						</div>

						<div
							data-testid="usage-saved-tokens-card"
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
							}}
						>
							<div className="muted" style={{ fontSize: "12px" }}>
								累计缓存节省输入 Token
							</div>
							<div style={{ fontSize: "20px", fontWeight: 600 }}>
								{formatTokens(stats.totals.cachedTokens)}
							</div>
							<div className="muted" style={{ fontSize: "12px" }}>
								{stats.totals.cacheMeasuredPromptTokens > 0
									? `免重复输入 · 实测输入 ${formatTokens(stats.totals.cacheMeasuredPromptTokens)}`
									: "等待渠道上报缓存字段"}
							</div>
						</div>

						<div
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
							}}
						>
							<div className="muted" style={{ fontSize: "12px" }}>
								平均速度 / 首字
							</div>
							<div style={{ fontSize: "20px", fontWeight: 600 }}>
								{formatSpeed(stats.totals.avgTokensPerSec)}
							</div>
							<div className="muted" style={{ fontSize: "12px" }}>
								首字 {formatLatency(stats.totals.avgFirstTokenMs)}
							</div>
						</div>
					</div>

					{stats.byRole.length > 0 ? (
						<div>
							<h3 style={{ fontSize: "14px", margin: "0 0 8px" }}>
								按角色分布
							</h3>
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									gap: "8px",
								}}
							>
								{stats.byRole.map((entry) => (
									<div
										key={entry.role}
										style={{
											padding: "8px 12px",
											borderRadius: "var(--radius, 8px)",
											border: "1px solid var(--line)",
											fontSize: "13px",
										}}
									>
										<strong>{USAGE_ROLE_LABELS[entry.role]}</strong>{" "}
										<span className="muted">
											{entry.calls} 次 · {formatTokens(entry.totalTokens)}
											{entry.cacheHitRate !== null
												? ` · 缓存 ${formatPercent(entry.cacheHitRate)}`
												: ""}
											{entry.steadyCacheHitRate !== null
												? `（稳态 ${formatPercent(entry.steadyCacheHitRate)}）`
												: ""}
										</span>
									</div>
								))}
							</div>
						</div>
					) : null}

					{stats.byModel.length > 0 ? (
						<div>
							<h3 style={{ fontSize: "14px", margin: "0 0 8px" }}>
								按模型分布
							</h3>
							<div
								style={{ display: "flex", flexDirection: "column", gap: "8px" }}
							>
								{stats.byModel.map((entry) => {
									const total = entry.promptTokens + entry.completionTokens;
									const widthPct = Math.max(
										3,
										Math.round((total / maxModelTokens) * 100),
									);
									return (
										<div
											key={`${entry.model}-${entry.channel ?? "default"}`}
											style={{
												display: "flex",
												flexDirection: "column",
												gap: "4px",
											}}
										>
											<div
												style={{
													display: "flex",
													justifyContent: "space-between",
													gap: "8px",
													fontSize: "13px",
												}}
											>
												<span>
													<strong>{entry.model}</strong>
													{entry.channel !== null ? (
														<span className="muted"> · {entry.channel}</span>
													) : null}
												</span>
												<span className="muted">
													{entry.calls} 次 · {formatTokens(total)} · 缓存{" "}
													{formatPercent(entry.cacheHitRate)} ·{" "}
													{formatSpeed(entry.avgTokensPerSec)}
												</span>
											</div>
											<div
												style={{
													height: "6px",
													borderRadius: "999px",
													background: "var(--soft)",
													overflow: "hidden",
												}}
											>
												<div
													style={{
														width: `${widthPct}%`,
														height: "100%",
														background: "var(--cinnabar)",
													}}
												/>
											</div>
										</div>
									);
								})}
							</div>
						</div>
					) : stats.totalCalls === 0 ? (
						<p className="muted" style={{ margin: 0 }}>
							所选时间范围内暂无模型调用记录。
						</p>
					) : null}

					{stats.byMode.length > 0 ? (
						<div>
							<h3 style={{ fontSize: "14px", margin: "0 0 8px" }}>
								按写法分布
							</h3>
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									gap: "8px",
								}}
							>
								{stats.byMode.map((entry) => (
									<div
										key={entry.mode}
										style={{
											padding: "8px 12px",
											borderRadius: "var(--radius, 8px)",
											border: "1px solid var(--line)",
											fontSize: "13px",
										}}
									>
										<strong>{WRITING_MODE_LABELS[entry.mode]}</strong>{" "}
										<span className="muted">
											{entry.calls} 次 ·{" "}
											{formatTokens(
												entry.promptTokens + entry.completionTokens,
											)}{" "}
											· 缓存 {formatPercent(entry.cacheHitRate)}
										</span>
									</div>
								))}
							</div>
						</div>
					) : null}

					{stats.byDay.length > 0 ? (
						<div
							data-testid="usage-cache-trend"
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
								display: "flex",
								flexDirection: "column",
								gap: "8px",
							}}
						>
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									alignItems: "center",
									justifyContent: "space-between",
									gap: "8px",
								}}
							>
								<h3 style={{ fontSize: "14px", margin: 0 }}>
									按日缓存命中率趋势
								</h3>
								<span className="muted" style={{ fontSize: "12px" }}>
									近 {cacheTrendPoints.length} 日 · 累计节省{" "}
									{formatTokens(stats.totals.cachedTokens)} 输入 Token
								</span>
							</div>
							<CacheSparkline
								points={cacheTrendPoints}
								ariaLabel="按日提示词缓存命中率趋势图"
								emptyText="所选周期内渠道尚未上报缓存命中数据。"
								testId="usage-cache-sparkline"
							/>
						</div>
					) : null}

					{stats.byDay.length > 0 ? (
						<div>
							<h3 style={{ fontSize: "14px", margin: "0 0 8px" }}>按日消耗</h3>
							<div
								style={{ display: "flex", flexDirection: "column", gap: "6px" }}
							>
								{stats.byDay.slice(-14).map((day) => {
									const dayCalls =
										day.calls + day.backgroundCalls + day.assistantCalls;
									const total =
										day.promptTokens +
										day.completionTokens +
										day.backgroundTokens +
										day.assistantTokens;
									const widthPct = Math.max(
										2,
										Math.round((total / maxDayTokens) * 100),
									);
									return (
										<div
											key={day.date}
											style={{
												display: "grid",
												gridTemplateColumns: "92px 1fr auto",
												alignItems: "center",
												gap: "10px",
												fontSize: "12px",
											}}
										>
											<span className="muted">{day.date}</span>
											<div
												style={{
													height: "8px",
													borderRadius: "999px",
													background: "var(--soft)",
													overflow: "hidden",
												}}
											>
												<div
													style={{
														width: `${widthPct}%`,
														height: "100%",
														background: "var(--cinnabar)",
													}}
												/>
											</div>
											<span className="muted">
												{dayCalls} 次 · {formatTokens(total)}
												{day.cacheHitRate !== null
													? ` · 缓存 ${formatPercent(day.cacheHitRate)}`
													: ""}
											</span>
										</div>
									);
								})}
							</div>
						</div>
					) : null}
				</div>
			) : null}

			<div
				style={{
					marginTop: "18px",
					paddingTop: "14px",
					borderTop: "1px solid var(--line)",
					display: "flex",
					flexDirection: "column",
					gap: "10px",
				}}
			>
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						justifyContent: "space-between",
						gap: "10px",
					}}
				>
					<div>
						<h3 style={{ fontSize: "14px", margin: 0 }}>脱敏诊断包</h3>
						<p
							className="muted"
							style={{ margin: "4px 0 0", fontSize: "12px" }}
						>
							仅包含版本、运行环境、渠道拓扑摘要（不含密钥与环境变量值）、错误类型计数与沙箱拦截统计，不包含故事标题、角色卡名、正文内容或本地绝对路径。
						</p>
					</div>
					<div style={{ display: "flex", gap: "8px" }}>
						<button
							type="button"
							className="btn sm"
							onClick={() => void handleTogglePreview()}
						>
							{previewOpen ? "收起摘要" : "查看摘要"}
						</button>
						<button
							type="button"
							className="btn gold sm"
							disabled={exporting}
							onClick={() => void handleExportBundle()}
						>
							{exporting ? "导出中…" : "导出诊断包 (.json)"}
						</button>
					</div>
				</div>

				{previewOpen ? (
					previewLoading && bundlePreview === null ? (
						<p className="muted" style={{ margin: 0, fontSize: "12px" }}>
							读取诊断摘要中…
						</p>
					) : bundlePreview !== null ? (
						<div
							data-testid="diagnostics-summary"
							style={{
								padding: "10px 12px",
								borderRadius: "var(--radius, 8px)",
								border: "1px solid var(--line)",
								background: "var(--sheet)",
								fontSize: "12px",
								display: "grid",
								gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
								gap: "8px",
							}}
						>
							<div>
								<span className="muted">版本 / Schema：</span>v
								{bundlePreview.app.version.major}.
								{bundlePreview.app.version.minor}.
								{bundlePreview.app.version.patch} / v
								{bundlePreview.app.schemaVersion}
							</div>
							<div>
								<span className="muted">运行环境：</span>
								{bundlePreview.runtime.nodeVersion} (
								{bundlePreview.runtime.platform}/{bundlePreview.runtime.arch})
							</div>
							<div>
								<span className="muted">渠道 / 模型：</span>
								{bundlePreview.channels.channelCount} 渠道 ·{" "}
								{bundlePreview.channels.modelCount} 模型
							</div>
							<div>
								<span className="muted">故事 / 楼层：</span>
								{bundlePreview.database.storyCount} 故事 ·{" "}
								{bundlePreview.database.nodeCount} 楼层
							</div>
							<div>
								<span className="muted">后台失败任务：</span>
								{bundlePreview.backgroundJobs.counts.failed ?? 0}
							</div>
							<div>
								<span className="muted">沙箱拦截总计：</span>
								{bundlePreview.sandboxRejections.total}
							</div>
						</div>
					) : null
				) : null}
			</div>
		</div>
	);
}

export default UsageDiagnosticsCard;
