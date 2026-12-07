import type {
	StoryRegexTestResponse,
	StoryRegexTestScope,
	StoryRegexTestStepView,
} from "@dramaticer/protocol";
import { type FormEvent, useEffect, useId, useState } from "react";
import { api } from "../api";
import { Seg, errorText, isImeComposing } from "./ui";

const SCOPE_OPTIONS: readonly {
	readonly v: StoryRegexTestScope;
	readonly label: string;
}[] = [
	{ v: "display", label: "显示" },
	{ v: "prompt", label: "发送" },
	{ v: "thinking", label: "思考" },
];

const SOURCE_LABEL: Readonly<Record<StoryRegexTestStepView["source"], string>> =
	{
		card: "角色卡",
		preset: "预设",
		global: "全局",
	};

function stepStatusBadge(step: StoryRegexTestStepView): {
	readonly label: string;
	readonly className: string;
} {
	if (step.error !== null) return { label: "报错", className: "pill bad" };
	if (!step.applicable) return { label: "跳过", className: "pill mute" };
	if (step.matched && step.changed) {
		return { label: "命中并替换", className: "pill ok" };
	}
	if (step.matched) return { label: "命中未改", className: "pill gold" };
	return { label: "未命中", className: "pill mute" };
}

/** 设定页「脚本与权限」0-LLM 正则实时测试器：默认折叠，逐条展示命中、耗时、故障隔离报错与最终结果对比。 */
export function RegexTestPanel({
	storyId,
	ruleCount,
	initialOpen = false,
	initialResult = null,
}: {
	readonly storyId: string;
	readonly ruleCount?: number;
	readonly initialOpen?: boolean;
	readonly initialResult?: StoryRegexTestResponse | null;
}) {
	const panelId = useId();
	const textareaId = useId();
	const [open, setOpen] = useState(initialOpen);
	const [scope, setScope] = useState<StoryRegexTestScope>("display");
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [sampling, setSampling] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [result, setResult] = useState<StoryRegexTestResponse | null>(
		initialResult,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清空上次测试结果
	useEffect(() => {
		setResult(initialResult);
		setError(null);
	}, [storyId]);

	const hasText = text.trim().length > 0;

	const runTest = (event?: FormEvent) => {
		event?.preventDefault();
		if (busy || !hasText) return;
		setBusy(true);
		setError(null);
		void api
			.testStoryRegex(storyId, { scope, text })
			.then((next) => setResult(next))
			.catch((caught: unknown) => setError(errorText(caught)))
			.finally(() => setBusy(false));
	};

	const fillFromLatestFloor = () => {
		if (busy || sampling) return;
		setSampling(true);
		setError(null);
		void api
			.getPath(storyId, { limit: 12 })
			.then((path) => {
				const nodes = path.nodes;
				let picked = "";
				for (let i = nodes.length - 1; i >= 0; i -= 1) {
					const node = nodes[i];
					if (node?.role === "assistant" && node.raw.trim().length > 0) {
						picked = node.raw;
						break;
					}
				}
				if (picked.length === 0) {
					for (let i = nodes.length - 1; i >= 0; i -= 1) {
						const node = nodes[i];
						if (node !== undefined && node.raw.trim().length > 0) {
							picked = node.raw;
							break;
						}
					}
				}
				if (picked.length === 0) {
					setError("当前故事还没有可用楼层正文");
					return;
				}
				setText(picked);
				setResult(null);
			})
			.catch((caught: unknown) => setError(errorText(caught)))
			.finally(() => setSampling(false));
	};

	const changed = result !== null && result.finalText !== result.inputText;

	return (
		<div
			className="sandbox-block"
			data-testid="regex-test-panel"
			aria-label="正则测试"
		>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					gap: 10,
				}}
			>
				<button
					type="button"
					className="btn sm"
					aria-expanded={open}
					aria-controls={panelId}
					onClick={() => setOpen((value) => !value)}
				>
					{open ? "收起正则测试" : "正则测试"}
				</button>
				{ruleCount !== undefined && ruleCount > 0 ? (
					<span className="pill mute num">{ruleCount} 条规则</span>
				) : null}
				<span className="muted" style={{ fontSize: 13 }}>
					输入样例文本，逐条查看正则命中、耗时、报错与最终结果对比（不调用模型，不改原文）
				</span>
			</div>

			{open ? (
				<div id={panelId} className="card" style={{ marginTop: 10 }}>
					<form onSubmit={runTest}>
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
								marginBottom: 8,
							}}
						>
							<label htmlFor={textareaId} className="label">
								样例文本
							</label>
							<Seg<StoryRegexTestScope>
								small
								label="作用范围"
								value={scope}
								options={SCOPE_OPTIONS}
								onChange={setScope}
							/>
						</div>
						<textarea
							id={textareaId}
							className="v4in"
							rows={3}
							style={{ width: "100%", resize: "vertical" }}
							placeholder="粘贴一段正文、发送文本或思考片段进行测试…（Ctrl/Cmd+Enter 快速运行）"
							value={text}
							onChange={(event) => setText(event.target.value)}
							onKeyDown={(event) => {
								if (isImeComposing(event)) return;
								if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
									event.preventDefault();
									runTest();
								}
							}}
							disabled={busy}
						/>
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
								marginTop: 8,
							}}
						>
							<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
								<button
									type="button"
									className="btn ghost sm"
									disabled={busy || sampling}
									onClick={fillFromLatestFloor}
								>
									{sampling ? "读取中…" : "取末楼正文"}
								</button>
								{!hasText ? (
									<span className="muted" style={{ fontSize: 12 }}>
										请输入样例文本或取末楼正文后运行
									</span>
								) : null}
							</div>
							<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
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
								<button
									type="submit"
									className="btn sm gold"
									disabled={busy || !hasText}
									title={
										hasText
											? "运行正则测试（Ctrl/Cmd+Enter）"
											: "请先输入样例文本"
									}
								>
									{busy ? "测试中…" : "运行测试"}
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
						<div style={{ marginTop: 12, display: "grid", gap: 10 }}>
							<output
								style={{
									display: "flex",
									flexWrap: "wrap",
									alignItems: "center",
									gap: 8,
									fontSize: 13,
								}}
							>
								<strong>
									命中 {result.matchedRules} / 执行 {result.executedRules} 条
								</strong>
								<span className="pill mute num">
									共 {result.totalRules} 条规则
								</span>
								<span className="pill mute num">
									总耗时 {result.totalDurationMs} ms
								</span>
								{result.errorRules > 0 ? (
									<span className="pill bad">
										报错 {result.errorRules} 条（已隔离）
									</span>
								) : null}
								<span className={changed ? "pill ok" : "pill mute"}>
									{changed ? "最终结果有变化" : "与原文一致"}
								</span>
								{!result.regexEnabled && result.scope === "display" ? (
									<span className="muted">
										当前故事「酒馆美化正则」已关闭，以下为只读试跑预览
									</span>
								) : null}
							</output>

							<div className="regex-diff-grid">
								<section aria-label="测试原文">
									<span className="label">原文</span>
									<pre className="regex-preview">
										<code>{result.inputText || "（空）"}</code>
									</pre>
								</section>
								<section aria-label="正则替换最终结果">
									<span className="label">最终结果</span>
									<pre className="regex-preview">
										<code>{result.finalText || "（空）"}</code>
									</pre>
								</section>
							</div>

							{result.steps.length === 0 ? (
								<p className="muted" style={{ margin: 0 }}>
									当前故事暂无已配置的正则脚本。
								</p>
							) : (
								<ul
									className="domainlist"
									style={{ listStyle: "none", margin: 0, padding: 0 }}
								>
									{result.steps.map((step) => {
										const badge = stepStatusBadge(step);
										return (
											<li
												key={`${step.source}:${step.id}:${step.name}`}
												className="sandbox-cap-row"
												style={{ alignItems: "flex-start" }}
											>
												<div className="sandbox-cap-info" style={{ flex: 1 }}>
													<div
														style={{
															display: "flex",
															flexWrap: "wrap",
															alignItems: "center",
															gap: 6,
														}}
													>
														<b>{step.name}</b>
														<span className="pill mute">
															{SOURCE_LABEL[step.source]}
														</span>
														<span className={badge.className}>
															{badge.label}
														</span>
														{step.applicable ? (
															<span className="pill mute num">
																{step.durationMs} ms
															</span>
														) : null}
													</div>
													<code className="regex-pattern">{step.pattern}</code>
													{step.error !== null ? (
														<div className="regex-step-err">{step.error}</div>
													) : step.skipReason !== null ? (
														<small className="muted">{step.skipReason}</small>
													) : step.changed ? (
														<small className="muted">
															替换后：{step.outputPreview}
														</small>
													) : null}
												</div>
											</li>
										);
									})}
								</ul>
							)}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
