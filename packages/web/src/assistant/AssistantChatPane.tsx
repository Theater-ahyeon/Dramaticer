import type {
	AssistantContextUsage,
	AssistantConversationDetailView,
	AssistantConversationStatus,
	AssistantConversationView,
	AssistantMessageView,
	AssistantPermission,
	AssistantSkillId,
	AssistantSkillView,
	AssistantThinking,
	ModelView,
	UpdateAssistantConversationRequest,
} from "@dramaticer/protocol";
import { isAssistantSkillId } from "@dramaticer/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ErrorNotice } from "../components/ErrorNotice";
import { formatFriendlyModelError } from "../lib/model-errors";
import { useToast } from "../lib/toast";
import { isImeComposing } from "../lib/ui-helpers";
import {
	contextLevel,
	contextPartsLabel,
	contextPercentLabel,
	formatOrdinalRanges,
} from "./context-usage";
import {
	ASSISTANT_PERMISSION_OPTIONS,
	ASSISTANT_THINKING_OPTIONS,
	canCancel,
	conversationStatusLabel,
	isAssistantFailure,
	permissionLabel,
} from "./permissions";
import type { AssistantRunState } from "./stream";

export interface AssistantQuickTask {
	readonly id: string;
	readonly label: string;
	readonly prompt: string;
	readonly skill: AssistantSkillId;
}

export const ASSISTANT_QUICK_TASKS: readonly AssistantQuickTask[] = [
	{
		id: "check-ooc",
		label: "检查近 5 楼 OOC 与冲突",
		prompt: "帮我检查最近 5 楼正文和当前记忆、设定之间有没有 OOC 或事实冲突。",
		skill: "troubleshoot",
	},
	{
		id: "review-clues",
		label: "梳理未收伏笔",
		prompt:
			"帮我梳理当前故事尚未回收的伏笔与剧情线，并给出下一阶段的推进建议。",
		skill: "strategy",
	},
	{
		id: "add-lore",
		label: "新增一条世界设定",
		prompt:
			"帮我为当前故事补充一条新的世界设定条目：先查看现有设定避免重复，再生成待确认提案。",
		skill: "card_workshop",
	},
	{
		id: "revise-character",
		label: "修订角色状态",
		prompt:
			"帮我查看当前台账里的角色状态，并准备一条角色状态修订的待批准变更卡。",
		skill: "ledger_revision",
	},
];

function ContextRing({ usage }: { usage: AssistantContextUsage }) {
	const circumference = 2 * Math.PI * 18;
	const filled = Math.min(1, Math.max(0, usage.percent)) * circumference;
	return (
		<div
			className={`assistant-context assistant-context-${contextLevel(usage)}`}
			title={contextPartsLabel(usage)}
			aria-label={`上下文用量 ${contextPercentLabel(usage)}`}
		>
			<svg viewBox="0 0 44 44" role="img" aria-hidden="true">
				<circle
					className="assistant-context-track"
					cx="22"
					cy="22"
					r="18"
					fill="none"
				/>
				<circle
					className="assistant-context-fill"
					cx="22"
					cy="22"
					r="18"
					fill="none"
					strokeDasharray={`${filled} ${circumference}`}
					transform="rotate(-90 22 22)"
				/>
			</svg>
			<span className="assistant-context-label">
				{contextPercentLabel(usage)}
			</span>
			<span className="assistant-context-used">
				已用 {usage.used}/{usage.budget} 字
			</span>
		</div>
	);
}

function messageRoleLabel(role: AssistantMessageView["role"]): string {
	switch (role) {
		case "user":
			return "你";
		case "assistant":
			return "助手";
		case "tool":
			return "工具";
		case "system":
			return "摘要";
	}
}

const INLINE_MD_RE =
	/\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|`([^`\n]+)`/g;

function renderInlineMarkdown(text: string): ReactNode {
	INLINE_MD_RE.lastIndex = 0;
	if (!INLINE_MD_RE.test(text)) return text;
	INLINE_MD_RE.lastIndex = 0;
	const parts: ReactNode[] = [];
	let cursor = 0;
	let key = 0;
	for (const match of text.matchAll(INLINE_MD_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) parts.push(text.slice(cursor, idx));
		if (match[1] !== undefined) {
			parts.push(
				<strong key={`bi-${key}`}>
					<em>{match[1]}</em>
				</strong>,
			);
		} else if (match[2] !== undefined) {
			parts.push(<strong key={`b-${key}`}>{match[2]}</strong>);
		} else if (match[3] !== undefined) {
			parts.push(<em key={`i-${key}`}>{match[3]}</em>);
		} else if (match[4] !== undefined) {
			parts.push(<del key={`d-${key}`}>{match[4]}</del>);
		} else if (match[5] !== undefined) {
			parts.push(
				<code key={`c-${key}`} className="prose-inline-code">
					{match[5]}
				</code>,
			);
		}
		key += 1;
		cursor = idx + match[0].length;
	}
	if (cursor < text.length) parts.push(text.slice(cursor));
	return parts;
}

/** 助手消息轻量 Markdown 渲染：标题、引用、列表、代码块与行内格式。 */
export function renderAssistantMarkdown(text: string): ReactNode {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const blocks: ReactNode[] = [];
	let i = 0;
	let blockKey = 0;

	while (i < lines.length) {
		const line = lines[i] ?? "";
		const trimmed = line.trim();
		if (trimmed.length === 0) {
			i += 1;
			continue;
		}
		if (trimmed.startsWith("```")) {
			const codeLines: string[] = [];
			i += 1;
			while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
				codeLines.push(lines[i] ?? "");
				i += 1;
			}
			if (i < lines.length) i += 1;
			blocks.push(
				<pre key={`code-${blockKey}`} className="prose-code">
					<code>{codeLines.join("\n")}</code>
				</pre>,
			);
			blockKey += 1;
			continue;
		}
		const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
		if (heading?.[2] !== undefined) {
			blocks.push(
				<h4
					key={`h-${blockKey}`}
					style={{ margin: "6px 0 4px", fontSize: "0.95em", fontWeight: 600 }}
				>
					{renderInlineMarkdown(heading[2])}
				</h4>,
			);
			blockKey += 1;
			i += 1;
			continue;
		}
		if (/^>\s?/.test(trimmed)) {
			const quoteLines: string[] = [];
			while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
				quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
				i += 1;
			}
			blocks.push(
				<blockquote
					key={`q-${blockKey}`}
					style={{
						margin: "4px 0",
						paddingLeft: 10,
						borderLeft: "2px solid var(--line-strong)",
						color: "var(--muted)",
					}}
				>
					{quoteLines.map((qLine, qIdx) => (
						<p
							key={`ql-${qIdx}-${qLine.slice(0, 8)}`}
							style={{ margin: "2px 0" }}
						>
							{renderInlineMarkdown(qLine)}
						</p>
					))}
				</blockquote>,
			);
			blockKey += 1;
			continue;
		}
		if (/^[-*•]\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^[-*•]\s+/.test((lines[i] ?? "").trim())) {
				items.push((lines[i] ?? "").trim().replace(/^[-*•]\s+/, ""));
				i += 1;
			}
			blocks.push(
				<ul
					key={`ul-${blockKey}`}
					style={{ margin: "4px 0", paddingLeft: 18, lineHeight: 1.55 }}
				>
					{items.map((item, idx) => (
						<li key={`li-${idx}-${item.slice(0, 8)}`}>
							{renderInlineMarkdown(item)}
						</li>
					))}
				</ul>,
			);
			blockKey += 1;
			continue;
		}
		if (/^\d+\.\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
				items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
				i += 1;
			}
			blocks.push(
				<ol
					key={`ol-${blockKey}`}
					style={{ margin: "4px 0", paddingLeft: 18, lineHeight: 1.55 }}
				>
					{items.map((item, idx) => (
						<li key={`oli-${idx}-${item.slice(0, 8)}`}>
							{renderInlineMarkdown(item)}
						</li>
					))}
				</ol>,
			);
			blockKey += 1;
			continue;
		}
		const paraLines: string[] = [];
		while (i < lines.length) {
			const cur = (lines[i] ?? "").trim();
			if (
				cur.length === 0 ||
				cur.startsWith("```") ||
				/^(#{1,4})\s+/.test(cur) ||
				/^>\s?/.test(cur) ||
				/^[-*•]\s+/.test(cur) ||
				/^\d+\.\s+/.test(cur)
			) {
				break;
			}
			paraLines.push(lines[i] ?? "");
			i += 1;
		}
		blocks.push(
			<p
				key={`p-${blockKey}`}
				style={{
					margin: "4px 0",
					whiteSpace: "pre-wrap",
					overflowWrap: "anywhere",
					lineHeight: 1.6,
				}}
			>
				{renderInlineMarkdown(paraLines.join("\n"))}
			</p>,
		);
		blockKey += 1;
	}
	return <div className="assistant-markdown">{blocks}</div>;
}

export function AssistantChatPane({
	active,
	detail,
	messages,
	run,
	skills,
	models,
	statusValue,
	running,
	streaming,
	busy,
	input,
	canRetry = false,
	onInputChange,
	onCreateConversation,
	onUpdateConversation,
	onCancelRun,
	onCompactContext,
	onSendMessage,
	onRetryLast,
}: {
	readonly active: AssistantConversationView | null;
	readonly detail: AssistantConversationDetailView | null;
	readonly messages: readonly AssistantMessageView[];
	readonly run: AssistantRunState;
	readonly skills: readonly AssistantSkillView[];
	readonly models: readonly ModelView[];
	readonly statusValue: AssistantConversationStatus;
	readonly running: boolean;
	readonly streaming: boolean;
	readonly busy: boolean;
	readonly input: string;
	readonly canRetry?: boolean;
	readonly onInputChange: (value: string) => void;
	readonly onCreateConversation: () => Promise<void>;
	readonly onUpdateConversation: (
		patch: UpdateAssistantConversationRequest,
	) => Promise<void>;
	readonly onCancelRun: () => Promise<void>;
	readonly onCompactContext: (instructions: string) => Promise<boolean>;
	readonly onSendMessage: () => Promise<void>;
	readonly onRetryLast?: () => Promise<void>;
}) {
	const toast = useToast();
	const [compactInput, setCompactInput] = useState("");
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const messagesRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const pinnedRef = useRef(true);
	const scrollSignal = `${messages.length}:${run.text.length}:${run.thinking.length}:${run.tools.length}`;

	const copyMessageText = async (key: string, text: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(text);
			setCopiedKey(key);
			window.setTimeout(() => {
				setCopiedKey((current) => (current === key ? null : current));
			}, 1800);
		} catch {
			toast("复制失败，请手动选中复制");
		}
	};

	const isCoarsePointer =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(pointer: coarse)").matches;
	const friendlyRunError =
		run.error === null ? null : formatFriendlyModelError(run.error);
	const showStatusFailure =
		isAssistantFailure(statusValue) && run.error === null;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 消息或流式增量到达且贴底时自动滚动
	useEffect(() => {
		const el = messagesRef.current;
		if (el && pinnedRef.current) {
			el.scrollTop = el.scrollHeight;
		}
	}, [scrollSignal]);
	const activeId = active?.id ?? null;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时清空压缩输入框
	useEffect(() => {
		setCompactInput("");
	}, [activeId]);

	const activeSkill =
		active === null
			? null
			: (skills.find((item) => item.id === active.skill) ?? null);

	return (
		<section className="assistant-conversation" aria-label="当前会话">
			{active === null ? (
				<div className="assistant-empty">
					<p className="muted">
						还没有会话。建一个之后，可以在顶部切换技能，让助手排查问题或协助修订记忆、设定与配置。
					</p>
					<button
						type="button"
						className="btn gold"
						disabled={busy}
						onClick={() => {
							void onCreateConversation();
						}}
					>
						新建一个会话
					</button>
				</div>
			) : (
				<>
					{skills.length > 0 ? (
						<div className="assistant-skill-wrap">
							<section className="assistant-skill-bar" aria-label="助手技能">
								{skills.map((skill) => {
									const selected = active.skill === skill.id;
									return (
										<button
											key={skill.id}
											type="button"
											className={
												selected
													? "assistant-skill-pill active"
													: "assistant-skill-pill"
											}
											aria-pressed={selected}
											disabled={busy || running}
											title={skill.description}
											onClick={() => {
												if (selected || !isAssistantSkillId(skill.id)) return;
												void onUpdateConversation({ skill: skill.id });
											}}
										>
											{skill.name}
										</button>
									);
								})}
							</section>
							{activeSkill !== null ? (
								<p className="assistant-skill-desc muted">
									{activeSkill.description}
								</p>
							) : null}
						</div>
					) : null}
					<div className="assistant-controls">
						<details className="assistant-settings-toggle">
							<summary>
								会话设置（{permissionLabel(active.permission)}）
							</summary>
							<div className="assistant-settings-grid">
								<label>
									权限
									<select
										value={active.permission}
										disabled={busy}
										onChange={(event) =>
											void onUpdateConversation({
												permission: event.target.value as AssistantPermission,
											})
										}
									>
										{ASSISTANT_PERMISSION_OPTIONS.map((option) => (
											<option key={option.value} value={option.value}>
												{option.label}
											</option>
										))}
									</select>
								</label>
								<label>
									思考
									<select
										value={active.thinking}
										disabled={busy}
										onChange={(event) =>
											void onUpdateConversation({
												thinking: event.target.value as AssistantThinking,
											})
										}
									>
										{ASSISTANT_THINKING_OPTIONS.map((option) => (
											<option key={option.value} value={option.value}>
												{option.label}
											</option>
										))}
									</select>
								</label>
								<label>
									模型
									<select
										value={active.modelAlias ?? ""}
										disabled={busy}
										onChange={(event) =>
											void onUpdateConversation({
												modelAlias:
													event.target.value.length === 0
														? null
														: event.target.value,
											})
										}
									>
										<option value="">默认（正文岗位）</option>
										{models
											.filter((model) => model.enabled)
											.map((model) => (
												<option key={model.alias} value={model.alias}>
													{model.alias}
												</option>
											))}
									</select>
								</label>
							</div>
						</details>
						<span className="assistant-status">
							{conversationStatusLabel(statusValue)}
						</span>
						{detail === null ? null : <ContextRing usage={detail.context} />}
						{canCancel(statusValue) ? (
							<button type="button" onClick={() => void onCancelRun()}>
								取消运行
							</button>
						) : null}
					</div>
					{showStatusFailure ? (
						<div style={{ display: "grid", gap: 6 }}>
							<ErrorNotice
								error={
									new Error(`上次运行${conversationStatusLabel(statusValue)}`)
								}
							/>
							{canRetry && onRetryLast !== undefined && !running ? (
								<div>
									<button
										type="button"
										className="btn sm"
										disabled={busy}
										onClick={() => void onRetryLast()}
									>
										重试上一条消息
									</button>
								</div>
							) : null}
						</div>
					) : null}
					<div
						className="assistant-messages"
						aria-live="polite"
						ref={messagesRef}
						onScroll={(event) => {
							const el = event.currentTarget;
							pinnedRef.current =
								el.scrollHeight - (el.scrollTop + el.clientHeight) < 80;
						}}
					>
						{messages.length === 0 && !running ? (
							<div className="assistant-starters" aria-label="快捷任务引导">
								<p className="muted">
									直接输入问题，或点选下方快捷任务（会自动切到对应技能）：
								</p>
								<div className="assistant-starter-chips">
									{ASSISTANT_QUICK_TASKS.map((task) => {
										const targetSkillName =
											skills.find((s) => s.id === task.skill)?.name ?? null;
										return (
											<button
												key={task.id}
												type="button"
												className="chip"
												disabled={busy}
												title={
													targetSkillName === null
														? task.prompt
														: `${targetSkillName}：${task.prompt}`
												}
												onClick={() => {
													if (
														active.skill !== task.skill &&
														skills.some((s) => s.id === task.skill)
													) {
														void onUpdateConversation({ skill: task.skill });
													}
													onInputChange(task.prompt);
													requestAnimationFrame(() =>
														textareaRef.current?.focus(),
													);
												}}
											>
												{task.label}
											</button>
										);
									})}
								</div>
							</div>
						) : null}
						{detail?.compaction === null ||
						detail?.compaction === undefined ? null : (
							<details className="assistant-compaction">
								<summary>
									已压缩 {detail.compaction.omittedMessageIds.length} 条消息
								</summary>
								<p className="muted">
									省略序号：
									{formatOrdinalRanges(detail.compaction.omittedMessageIds)}
								</p>
								<pre>{detail.compaction.summary}</pre>
							</details>
						)}
						{messages.map((message, index) => {
							const msgKey = `${message.ordinal}-${index}`;
							return (
								<article
									key={msgKey}
									className={`assistant-message assistant-message-${message.role}`}
								>
									<div
										className="assistant-message-role"
										style={{
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											gap: 8,
										}}
									>
										<span>{messageRoleLabel(message.role)}</span>
										{message.text.trim().length > 0 ? (
											<button
												type="button"
												className="btn ghost sm"
												aria-label={`复制${messageRoleLabel(message.role)}消息`}
												onClick={() =>
													void copyMessageText(msgKey, message.text)
												}
											>
												{copiedKey === msgKey ? "已复制" : "复制"}
											</button>
										) : null}
									</div>
									{message.role === "assistant" || message.role === "system" ? (
										renderAssistantMarkdown(message.text)
									) : (
										<pre>{message.text}</pre>
									)}
								</article>
							);
						})}
						{running ? (
							<article className="assistant-message assistant-message-assistant">
								<p className="assistant-message-role">
									助手{run.status === "running" ? "（运行中）" : ""}
								</p>
								{run.text.length === 0 ? (
									<pre>正在思考…</pre>
								) : (
									renderAssistantMarkdown(run.text)
								)}
							</article>
						) : friendlyRunError === null ? null : (
							<div style={{ display: "grid", gap: 6 }}>
								<ErrorNotice error={new Error(friendlyRunError.summary)} />
								{friendlyRunError.detail !== null ? (
									<details className="assistant-thinking">
										<summary>查看原始错误</summary>
										<pre>{friendlyRunError.detail}</pre>
									</details>
								) : null}
								{canRetry && onRetryLast !== undefined ? (
									<div>
										<button
											type="button"
											className="btn sm"
											disabled={busy}
											onClick={() => void onRetryLast()}
										>
											重试上一条消息
										</button>
									</div>
								) : null}
							</div>
						)}
						{run.thinking.length === 0 ? null : (
							<details className="assistant-thinking">
								<summary>思考过程</summary>
								<pre>{run.thinking}</pre>
							</details>
						)}
						{run.tools.length === 0 ? null : (
							<details className="assistant-tools">
								<summary>工具活动（{run.tools.length}）</summary>
								<ul>
									{run.tools.map((tool, index) => (
										<li key={`${index}-${tool.name}`}>
											<span>{tool.name}</span>
											{tool.deniedPermission === null ? null : (
												<span className="assistant-denied">
													被拒绝（{tool.deniedPermission}）
												</span>
											)}
											{tool.ok === null ? (
												<span className="muted">进行中</span>
											) : (
												<span className="muted">
													{tool.ok ? "成功" : "失败"}
												</span>
											)}
											{tool.reason === null ? null : (
												<span className="muted">{tool.reason}</span>
											)}
											{tool.arguments === null ? null : (
												<pre>{JSON.stringify(tool.arguments)}</pre>
											)}
											{tool.result === null ? null : (
												<pre>{JSON.stringify(tool.result, null, 2)}</pre>
											)}
										</li>
									))}
								</ul>
							</details>
						)}
					</div>
					{messages.length > 0 ? (
						<form
							className="assistant-compact"
							onSubmit={(event) => {
								event.preventDefault();
								void onCompactContext(compactInput).then((ok) => {
									if (ok) setCompactInput("");
								});
							}}
						>
							<input
								type="text"
								aria-label="压缩要求"
								placeholder="压缩要求（可选）"
								value={compactInput}
								onChange={(event) => setCompactInput(event.target.value)}
							/>
							<button
								type="submit"
								disabled={busy || running || detail === null}
							>
								压缩上下文
							</button>
						</form>
					) : null}
					<form
						className="assistant-composer"
						onSubmit={(event) => {
							event.preventDefault();
							void onSendMessage();
						}}
					>
						<textarea
							ref={textareaRef}
							aria-label="给助手的消息"
							placeholder={
								isCoarsePointer
									? "输入问题或修改指令…"
									: "输入问题或修改指令…（Enter 发送，Shift+Enter 换行）"
							}
							rows={3}
							value={input}
							onChange={(event) => onInputChange(event.target.value)}
							onKeyDown={(event) => {
								const isTouch =
									typeof window !== "undefined" &&
									typeof window.matchMedia === "function" &&
									window.matchMedia("(pointer: coarse)").matches;
								if (
									isImeComposing(event) ||
									isTouch ||
									event.key !== "Enter" ||
									event.shiftKey
								) {
									return;
								}
								event.preventDefault();
								if (!streaming && !running && input.trim().length > 0) {
									void onSendMessage();
								}
							}}
						/>
						<div className="assistant-composer-actions">
							<button
								type="submit"
								disabled={streaming || running || input.trim().length === 0}
							>
								发送
							</button>
						</div>
					</form>
				</>
			)}
		</section>
	);
}
