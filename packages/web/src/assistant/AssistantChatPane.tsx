import type {
	AssistantContextUsage,
	AssistantConversationDetailView,
	AssistantConversationStatus,
	AssistantConversationView,
	AssistantMessageView,
	AssistantPermission,
	AssistantSkillView,
	AssistantThinking,
	ModelView,
	UpdateAssistantConversationRequest,
} from "@dramaticer/protocol";
import { isAssistantSkillId } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { ErrorNotice } from "../components/ErrorNotice";
import { isImeComposing } from "../v4/ui";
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
} from "./permissions";
import type { AssistantRunState } from "./stream";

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
	onInputChange,
	onCreateConversation,
	onUpdateConversation,
	onCancelRun,
	onCompactContext,
	onSendMessage,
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
	readonly onInputChange: (value: string) => void;
	readonly onCreateConversation: () => Promise<void>;
	readonly onUpdateConversation: (
		patch: UpdateAssistantConversationRequest,
	) => Promise<void>;
	readonly onCancelRun: () => Promise<void>;
	readonly onCompactContext: (instructions: string) => Promise<boolean>;
	readonly onSendMessage: () => Promise<void>;
}) {
	const [compactInput, setCompactInput] = useState("");
	const messagesRef = useRef<HTMLDivElement | null>(null);
	const pinnedRef = useRef(true);
	const scrollSignal = `${messages.length}:${run.text.length}:${run.thinking.length}:${run.tools.length}`;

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

	return (
		<section className="assistant-conversation" aria-label="当前会话">
			{active === null ? (
				<div className="assistant-empty">
					<p className="muted">
						还没有会话。建一个之后，助手会在这里回答，也能帮你改记忆、设定与设置。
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
					<div className="assistant-controls">
						<details className="assistant-settings-toggle">
							<summary>会话设置</summary>
							<div className="assistant-settings-grid">
								<label>
									技能
									<select
										value={active.skill}
										disabled={busy}
										onChange={(event) => {
											const skill = event.target.value;
											if (!isAssistantSkillId(skill)) return;
											void onUpdateConversation({ skill });
										}}
									>
										{skills.map((skill) => (
											<option key={skill.id} value={skill.id}>
												{skill.name}
											</option>
										))}
									</select>
								</label>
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
					<ErrorNotice
						error={
							isAssistantFailure(statusValue) && run.error === null
								? new Error(`上次运行${conversationStatusLabel(statusValue)}`)
								: null
						}
					/>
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
							<div className="assistant-starters" aria-label="快捷提问引导">
								<p className="muted">你可以直接问我，或点击下方引导开始：</p>
								<div className="assistant-starter-chips">
									{[
										"帮我检查当前故事的设定与记忆有没有冲突",
										"总结最近几楼的剧情走向与人物动机",
										"帮我调整当前故事的文风与写作偏好",
									].map((promptText) => (
										<button
											key={promptText}
											type="button"
											className="chip"
											onClick={() => onInputChange(promptText)}
										>
											{promptText}
										</button>
									))}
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
						{messages.map((message, index) => (
							<article
								key={`${message.ordinal}-${index}`}
								className={`assistant-message assistant-message-${message.role}`}
							>
								<p className="assistant-message-role">
									{messageRoleLabel(message.role)}
								</p>
								<pre>{message.text}</pre>
							</article>
						))}
						{running ? (
							<article className="assistant-message assistant-message-assistant">
								<p className="assistant-message-role">
									助手{run.status === "running" ? "（运行中）" : ""}
								</p>
								<pre>{run.text.length === 0 ? "正在思考…" : run.text}</pre>
							</article>
						) : run.error === null ? null : (
							<ErrorNotice error={new Error(run.error)} />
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
							aria-label="给助手的消息"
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
