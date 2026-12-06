import type {
	LoreSimulateMatchKind,
	StoryLoreSimulateResponse,
} from "@dramaticer/protocol";
import { type FormEvent, useEffect, useId, useState } from "react";
import { api } from "../api";
import { errorText, formatTokens } from "./ui";

const MATCH_KIND_BADGE: Readonly<
	Record<
		LoreSimulateMatchKind,
		{ readonly label: string; readonly className: string }
	>
> = {
	constant: { label: "常驻", className: "pill gold" },
	index: { label: "索引", className: "pill mute" },
	keyword: { label: "关键词命中", className: "pill ok" },
	entity: { label: "关联人物命中", className: "pill teal" },
};

/** 设定页 0-LLM「测试触发」折叠模拟器：预览给定文本会命中哪些条目与预计 token 占用。 */
export function LoreSimulatePanel({
	storyId,
	onLocateEntry,
	initialOpen = false,
	initialResult = null,
}: {
	readonly storyId: string;
	readonly onLocateEntry?: (entryId: string) => void;
	readonly initialOpen?: boolean;
	readonly initialResult?: StoryLoreSimulateResponse | null;
}) {
	const panelId = useId();
	const textareaId = useId();
	const [open, setOpen] = useState(initialOpen);
	const [text, setText] = useState("");
	const [includeRecentFloors, setIncludeRecentFloors] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<StoryLoreSimulateResponse | null>(
		initialResult,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清空上次模拟结果
	useEffect(() => {
		setResult(initialResult);
		setError(null);
	}, [storyId]);

	const runSimulation = (event?: FormEvent) => {
		event?.preventDefault();
		if (busy) return;
		setBusy(true);
		setError(null);
		void api
			.simulateStoryLore(storyId, {
				text,
				includeRecentFloors,
			})
			.then((next) => {
				setResult(next);
			})
			.catch((caught: unknown) => {
				setError(errorText(caught));
			})
			.finally(() => {
				setBusy(false);
			});
	};

	return (
		<section
			aria-label="测试触发"
			data-testid="lore-simulate-panel"
			style={{ margin: "12px 0" }}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<button
					type="button"
					className="btn sm"
					aria-expanded={open}
					aria-controls={panelId}
					onClick={() => setOpen((value) => !value)}
				>
					{open ? "收起测试触发" : "测试触发"}
				</button>
				<span className="muted" style={{ fontSize: 13 }}>
					输入测试文本，预览命中的世界书条目与预计 token 占用（不调用模型）
				</span>
			</div>

			{open ? (
				<div id={panelId} className="card" style={{ marginTop: 10 }}>
					<form onSubmit={runSimulation}>
						<label
							htmlFor={textareaId}
							className="label"
							style={{ display: "block", marginBottom: 6 }}
						>
							测试文本
						</label>
						<textarea
							id={textareaId}
							className="v4in"
							rows={3}
							style={{ width: "100%", resize: "vertical" }}
							placeholder="输入一段对话、行动或关键词（留空也可查看常驻条目）…"
							value={text}
							onChange={(event) => setText(event.target.value)}
							disabled={busy}
						/>
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 10,
								marginTop: 8,
							}}
						>
							<label
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
									fontSize: 13,
								}}
							>
								<input
									type="checkbox"
									checked={includeRecentFloors}
									onChange={(event) =>
										setIncludeRecentFloors(event.target.checked)
									}
									disabled={busy}
								/>
								结合最近 4 楼正文
							</label>
							<div style={{ display: "flex", gap: 8 }}>
								{text.length > 0 || result !== null ? (
									<button
										type="button"
										className="btn ghost sm"
										disabled={busy}
										onClick={() => {
											setText("");
											setResult(null);
											setError(null);
										}}
									>
										清空
									</button>
								) : null}
								<button type="submit" className="btn sm gold" disabled={busy}>
									{busy ? "检测中…" : "运行测试"}
								</button>
							</div>
						</div>
					</form>

					{error !== null ? (
						<div className="v4err" role="alert" style={{ marginTop: 10 }}>
							<span>{error}</span>
						</div>
					) : null}

					{result !== null ? (
						<div style={{ marginTop: 12 }}>
							<output
								style={{
									display: "flex",
									flexWrap: "wrap",
									alignItems: "center",
									gap: 8,
									marginBottom: 8,
									fontSize: 13,
								}}
							>
								<strong>命中 {result.hits.length} 条</strong>
								<span className="pill mute">
									预计占用 {formatTokens(result.keptTokens)} / 上限{" "}
									{formatTokens(result.tokenLimit)}
								</span>
								{result.droppedCount > 0 ? (
									<span className="pill bad">
										超出预算裁切 {result.droppedCount} 条（总计{" "}
										{formatTokens(result.totalTokens)}）
									</span>
								) : null}
								<span className="muted">
									模式：{result.importMode === "raw" ? "原样" : "优化"} · 已启用{" "}
									{result.activeEntries} / 共 {result.totalEntries} 条
									{result.disabledEntries > 0
										? `（已停用 ${result.disabledEntries}）`
										: ""}
									{result.excludedEntries > 0
										? `（正则排除 ${result.excludedEntries}）`
										: ""}
									{result.scannedRecentFloors > 0
										? ` · 已结合最近 ${result.scannedRecentFloors} 楼`
										: ""}
								</span>
							</output>

							{result.hits.length === 0 ? (
								<p className="muted" style={{ margin: "6px 0 0" }}>
									当前测试文本未命中任何条目。可以检查条目是否已停用、关键词拼写，或切换「原样」模式测试。
								</p>
							) : (
								<ul
									className="domainlist"
									style={{ listStyle: "none", margin: 0, padding: 0 }}
								>
									{result.hits.map((hit) => {
										const badge = MATCH_KIND_BADGE[hit.matchKind];
										return (
											<li
												key={hit.id}
												className="sandbox-cap-row"
												style={{ alignItems: "flex-start" }}
											>
												<div className="sandbox-cap-info">
													<div
														style={{
															display: "flex",
															flexWrap: "wrap",
															alignItems: "center",
															gap: 6,
														}}
													>
														<b>{hit.name}</b>
														<span className={badge.className}>
															{badge.label}
														</span>
														<span className="pill mute">
															{formatTokens(hit.tokens)}
														</span>
														{hit.budgetDropped ? (
															<span className="pill bad">预算裁切</span>
														) : null}
													</div>
													<small
														className="muted"
														style={{ display: "block", marginTop: 3 }}
													>
														{hit.reason}
													</small>
													{hit.matchedKeywords.length > 0 ||
													hit.matchedAliases.length > 0 ? (
														<div
															style={{
																display: "flex",
																flexWrap: "wrap",
																gap: 4,
																marginTop: 4,
															}}
														>
															{hit.matchedKeywords.map((kw) => (
																<code key={`kw:${kw}`} className="pill ok">
																	{kw}
																</code>
															))}
															{hit.matchedAliases.map((alias) => (
																<code
																	key={`alias:${alias}`}
																	className="pill teal"
																>
																	{alias}
																</code>
															))}
														</div>
													) : null}
												</div>
												{onLocateEntry !== undefined ? (
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => onLocateEntry(hit.id)}
													>
														定位条目
													</button>
												) : null}
											</li>
										);
									})}
								</ul>
							)}
						</div>
					) : null}
				</div>
			) : null}
		</section>
	);
}
