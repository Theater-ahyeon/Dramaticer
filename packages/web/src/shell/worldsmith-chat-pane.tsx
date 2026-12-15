import type { ChannelsView, WorldsmithSessionView } from "@dramaticer/protocol";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { isImeComposing } from "../lib/ui-helpers";
import { NEXT_TESTIDS } from "./testids";
import type { WorldsmithThinking } from "./useWorldsmithSession";

const INLINE_MD_RE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*/g;

function renderInlineMarkdown(text: string): ReactNode {
	const out: ReactNode[] = [];
	let cursor = 0;
	let key = 0;
	for (const match of text.matchAll(INLINE_MD_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) out.push(text.slice(cursor, idx));
		if (match[1] !== undefined)
			out.push(<strong key={`b${key}`}>{match[1]}</strong>);
		else if (match[2] !== undefined)
			out.push(<code key={`c${key}`}>{match[2]}</code>);
		else if (match[3] !== undefined)
			out.push(<em key={`i${key}`}>{match[3]}</em>);
		key += 1;
		cursor = idx + match[0].length;
	}
	if (cursor < text.length) out.push(text.slice(cursor));
	return out;
}

export interface StreamingTurnState {
	readonly active: boolean;
	readonly text: string;
	readonly thinking: string;
	readonly tools: readonly {
		readonly id: string;
		readonly name: string;
		readonly detail: string;
		readonly done: boolean;
		readonly ok?: boolean;
	}[];
}

export const EMPTY_STREAM: StreamingTurnState = {
	active: false,
	text: "",
	thinking: "",
	tools: [],
};

const TOOL_LABELS: Readonly<Record<string, string>> = {
	draft_read: "读取草案",
	draft_set_story_meta: "更新故事信息",
	draft_upsert_world_axiom: "写入世界法则",
	draft_remove_world_axiom: "移除世界法则",
	draft_upsert_entity: "写入角色档案",
	draft_remove_entity: "移除角色档案",
	draft_upsert_relation: "写入人物关系",
	draft_remove_relation: "移除人物关系",
	draft_upsert_thread: "写入未解伏笔",
	draft_remove_thread: "移除未解伏笔",
	draft_set_style: "设置文风与开场",
	draft_upsert_skill: "写入故事技能",
	draft_remove_skill: "移除故事技能",
};

export function WorldsmithChatPane({
	session,
	channels,
	stream,
	input,
	modelAlias,
	thinking,
	busy,
	isRunning,
	onInputChange,
	onModelChange,
	onThinkingChange,
	onSend,
	onCancel,
}: {
	readonly session: WorldsmithSessionView;
	readonly channels: ChannelsView | null;
	readonly stream: StreamingTurnState;
	readonly input: string;
	readonly modelAlias: string;
	readonly thinking: WorldsmithThinking;
	readonly busy: boolean;
	readonly isRunning: boolean;
	readonly onInputChange: (value: string) => void;
	readonly onModelChange: (value: string) => void;
	readonly onThinkingChange: (value: WorldsmithThinking) => void;
	readonly onSend: () => void;
	readonly onCancel: () => void;
}) {
	const logRef = useRef<HTMLDivElement | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const enabledModels = (channels?.models ?? []).filter(
		(model) => model.enabled,
	);
	const needsModel = channels !== null && channels.roles.writer === null;
	const messageCount = session.messages.length;
	const streamLength = stream.text.length + stream.tools.length;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 消息或流式增量变化时贴底滚动
	useEffect(() => {
		const el = logRef.current;
		if (el !== null) el.scrollTop = el.scrollHeight;
	}, [messageCount, streamLength]);

	const copy = async (id: string, text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setCopiedId(id);
		} catch {
			setCopiedId(null);
		}
	};

	return (
		<section className="ws-pane ws-chat-pane" aria-label="创世向导对话">
			<div className="ws-pane-head">
				<h2>共创对话</h2>
				<span className="ws-subtitle">共 {session.messages.length} 条记录</span>
			</div>

			<div className="ws-chat-log" ref={logRef}>
				{session.messages.length === 0 && !stream.active ? (
					<p className="next-muted">
						描述你想构建的题材、角色、文风或规则，向导会自动把设定同步到「世界草案」中。
					</p>
				) : null}

				{session.messages.map((msg) => (
					<article key={msg.id} className="ws-msg" data-role={msg.role}>
						<div className="ws-msg-head">
							<strong>{msg.role === "user" ? "创作者" : "创世向导"}</strong>
							{msg.text.trim().length === 0 ? null : (
								<button
									type="button"
									className="next-btn next-btn-ghost"
									aria-label="复制消息"
									onClick={() => void copy(msg.id, msg.text)}
								>
									{copiedId === msg.id ? "已复制" : "复制"}
								</button>
							)}
						</div>
						{msg.toolCalls === undefined ||
						msg.toolCalls.length === 0 ? null : (
							<div className="ws-tool-list">
								{msg.toolCalls.map((call, idx) => (
									<span
										key={`${msg.id}-${call.name}-${idx}`}
										className="ws-tool-chip"
									>
										{TOOL_LABELS[call.name] ?? call.name}
									</span>
								))}
							</div>
						)}
						<p className="ws-msg-body">{renderInlineMarkdown(msg.text)}</p>
					</article>
				))}

				{stream.active ? (
					<article className="ws-msg" data-role="assistant">
						<div className="ws-msg-head">
							<strong>创世向导（构思中…）</strong>
						</div>
						{stream.tools.length === 0 ? null : (
							<div className="ws-tool-list">
								{stream.tools.map((tool) => (
									<span
										key={tool.id}
										className="ws-tool-chip"
										data-active={!tool.done}
									>
										{TOOL_LABELS[tool.name] ?? tool.name}
										{tool.done ? (tool.ok === true ? " ✓" : " ✗") : " …"}
									</span>
								))}
							</div>
						)}
						{stream.thinking.length === 0 ? null : (
							<details className="ws-thinking-details">
								<summary>思考过程（{stream.thinking.length} 字）</summary>
								<div className="ws-thinking-box">{stream.thinking}</div>
							</details>
						)}
						<p className="ws-msg-body">
							{stream.text.length > 0
								? renderInlineMarkdown(stream.text)
								: "正在推演设定与写入草案…"}
						</p>
					</article>
				) : null}
			</div>

			<div className="ws-composer">
				<textarea
					aria-label="向创世向导发送消息"
					value={input}
					disabled={busy || isRunning}
					data-testid={NEXT_TESTIDS.worldsmithComposerInput}
					placeholder={
						needsModel
							? "请先前往「设置」连接模型后再发送…"
							: "描述世界规则、主角性格、主要矛盾或技能…"
					}
					onChange={(event) => onInputChange(event.target.value)}
					onKeyDown={(event) => {
						if (isImeComposing(event) || event.key !== "Enter") return;
						if (event.ctrlKey || event.metaKey) {
							event.preventDefault();
							onSend();
						}
					}}
				/>
				<div className="ws-composer-bar">
					<div className="ws-composer-controls">
						<select
							aria-label="选择构思模型"
							value={modelAlias}
							disabled={busy || isRunning}
							onChange={(event) => onModelChange(event.target.value)}
						>
							<option value="">默认写手模型</option>
							{enabledModels.map((model) => (
								<option key={model.alias} value={model.alias}>
									{model.alias}
								</option>
							))}
						</select>
						<select
							aria-label="思考强度"
							value={thinking}
							disabled={busy || isRunning}
							onChange={(event) =>
								onThinkingChange(event.target.value as WorldsmithThinking)
							}
						>
							<option value="off">思考：关闭</option>
							<option value="low">思考：低</option>
							<option value="high">思考：高</option>
						</select>
					</div>
					<div className="ws-topbar-actions">
						{isRunning ? (
							<button
								type="button"
								className="next-btn next-btn-ghost"
								data-testid={NEXT_TESTIDS.worldsmithCancelBtn}
								onClick={onCancel}
							>
								停止
							</button>
						) : (
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={busy || input.trim().length === 0}
								data-testid={NEXT_TESTIDS.worldsmithSendBtn}
								onClick={onSend}
							>
								发送
							</button>
						)}
					</div>
				</div>
			</div>
		</section>
	);
}
