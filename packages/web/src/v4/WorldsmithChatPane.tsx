import type { ChannelsView, WorldsmithSessionView } from "@dramaticer/protocol";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { isImeComposing, useToast } from "./ui";

const WS_MD_INLINE_RE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*/g;

function renderWsInlineMarkdown(text: string): ReactNode {
	WS_MD_INLINE_RE.lastIndex = 0;
	if (!WS_MD_INLINE_RE.test(text)) return text;
	WS_MD_INLINE_RE.lastIndex = 0;
	const out: ReactNode[] = [];
	let cursor = 0;
	let key = 0;
	for (const match of text.matchAll(WS_MD_INLINE_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) {
			out.push(text.slice(cursor, idx));
		}
		if (match[1] !== undefined) {
			out.push(<strong key={`b-${key}`}>{match[1]}</strong>);
		} else if (match[2] !== undefined) {
			out.push(<code key={`c-${key}`}>{match[2]}</code>);
		} else if (match[3] !== undefined) {
			out.push(<em key={`i-${key}`}>{match[3]}</em>);
		}
		key += 1;
		cursor = idx + match[0].length;
	}
	if (cursor < text.length) out.push(text.slice(cursor));
	return out;
}

export type ThinkingOption = NonNullable<WorldsmithSessionView["thinking"]>;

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

const QUICK_STARTERS: readonly string[] = [
	"我想共创一个雾港暗黑侦探社世界：两位性格反差的搭档、一条失踪案主线，并加一条防出戏审计禁用词规则。",
	"我想共创一个东方修真宗门暗战世界：内门试炼将启、各方势力暗流涌动，强调克制留白的古风叙事。",
	"我想共创一个近未来轨道空间站生活剧：资源配给紧张但人物关系温暖细腻，重点打磨角色档案与开场白。",
];

export function WorldsmithChatPane({
	session,
	channels,
	stream,
	input,
	modelAlias,
	thinking,
	busy,
	isRunning,
	chatLogRef,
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
	readonly thinking: ThinkingOption;
	readonly busy: boolean;
	readonly isRunning: boolean;
	readonly chatLogRef: RefObject<HTMLDivElement | null>;
	readonly onInputChange: (val: string) => void;
	readonly onModelChange: (val: string) => void;
	readonly onThinkingChange: (val: ThinkingOption) => void;
	readonly onSend: (promptOverride?: string) => void;
	readonly onCancel: () => void;
}) {
	const toast = useToast();
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const enabledModels = (channels?.models ?? []).filter((m) => m.enabled);
	const needsModel = channels !== null && channels.roles.writer === null;
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const pinnedRef = useRef(true);
	const messageCount = session.messages.length;
	const streamLen = stream.text.length + stream.tools.length;
	const isCoarsePointer =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(pointer: coarse)").matches;

	const copyMsg = async (id: string, text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setCopiedId(id);
			window.setTimeout(() => {
				setCopiedId((cur) => (cur === id ? null : cur));
			}, 1800);
		} catch {
			toast("复制失败，请手动选中复制");
		}
	};

	useEffect(() => {
		const el = chatLogRef.current;
		if (!el || !pinnedRef.current) return;
		if (messageCount >= 0 || streamLen >= 0) {
			el.scrollTop = el.scrollHeight;
		}
	}, [chatLogRef, messageCount, streamLen]);

	return (
		<section className="ws-pane ws-chat-pane" aria-label="创世向导对话">
			<div className="ws-pane-head">
				<h2>共创对话</h2>
				<span className="ws-subtitle">共 {session.messages.length} 条记录</span>
			</div>

			<div
				className="ws-chat-log"
				ref={chatLogRef}
				onScroll={(event) => {
					const el = event.currentTarget;
					pinnedRef.current =
						el.scrollHeight - (el.scrollTop + el.clientHeight) < 80;
				}}
			>
				{session.messages.length === 0 && !stream.active ? (
					<div className="ws-empty-chat">
						<div>
							直接描述你想构建的题材、角色、文风或规则，向导会自动把设定同步到右侧世界草案里。点击下方示例可直接填入输入框修改：
						</div>
						<div className="ws-prompt-chips">
							{QUICK_STARTERS.map((starter, idx) => (
								<button
									key={starter}
									type="button"
									className="btn sm"
									disabled={busy || isRunning}
									onClick={() => {
										onInputChange(starter);
										textareaRef.current?.focus();
									}}
								>
									示例 {idx + 1}：{starter}
								</button>
							))}
						</div>
					</div>
				) : null}

				{session.messages.map((msg) => (
					<article key={msg.id} className="ws-msg" data-role={msg.role}>
						<div className="ws-msg-head">
							<strong>{msg.role === "user" ? "创作者" : "创世向导"}</strong>
							<div
								style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
							>
								<span>{new Date(msg.createdAt).toLocaleTimeString()}</span>
								{msg.text.trim().length > 0 ? (
									<button
										type="button"
										className="btn ghost sm"
										aria-label="复制消息"
										onClick={() => void copyMsg(msg.id, msg.text)}
									>
										{copiedId === msg.id ? "已复制" : "复制"}
									</button>
								) : null}
							</div>
						</div>
						{msg.toolCalls && msg.toolCalls.length > 0 ? (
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
						) : null}
						<p className="ws-msg-body">{renderWsInlineMarkdown(msg.text)}</p>
					</article>
				))}

				{stream.active ? (
					<article className="ws-msg" data-role="assistant">
						<div className="ws-msg-head">
							<strong>创世向导（构思中…）</strong>
						</div>
						{stream.tools.length > 0 ? (
							<div className="ws-tool-list">
								{stream.tools.map((tool) => (
									<span
										key={tool.id}
										className="ws-tool-chip"
										data-active={!tool.done}
									>
										{TOOL_LABELS[tool.name] ?? tool.name}
										{tool.done ? (tool.ok ? " ✓" : " ✗") : " …"}
									</span>
								))}
							</div>
						) : null}
						{stream.thinking ? (
							<details className="ws-thinking-details">
								<summary>思考过程（{stream.thinking.length} 字）</summary>
								<div className="ws-thinking-box">{stream.thinking}</div>
							</details>
						) : null}
						<p className="ws-msg-body">
							{stream.text
								? renderWsInlineMarkdown(stream.text)
								: "正在推演设定与写入草案…"}
						</p>
					</article>
				) : null}
			</div>

			<div className="ws-composer">
				<textarea
					ref={textareaRef}
					aria-label="向创世向导发送消息"
					value={input}
					disabled={busy || isRunning}
					placeholder={
						needsModel
							? "请先前往「全局设置」连接模型后再发送…"
							: isCoarsePointer
								? "描述世界规则、主角性格、主要矛盾或技能…"
								: "描述世界规则、主角性格、主要矛盾或技能…（Enter 发送，Shift+Enter 换行）"
					}
					onChange={(e) => onInputChange(e.target.value)}
					onKeyDown={(e) => {
						if (isImeComposing(e) || e.key !== "Enter") return;
						if (e.ctrlKey || e.metaKey) {
							e.preventDefault();
							onSend();
							return;
						}
						if (!isCoarsePointer && !e.shiftKey) {
							e.preventDefault();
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
							onChange={(e) => onModelChange(e.target.value)}
						>
							<option value="">默认写手模型</option>
							{enabledModels.map((m) => (
								<option key={m.alias} value={m.alias}>
									{m.alias}
								</option>
							))}
						</select>
						<select
							aria-label="思考强度"
							value={thinking}
							disabled={busy || isRunning}
							onChange={(e) =>
								onThinkingChange(e.target.value as ThinkingOption)
							}
						>
							<option value="off">思考：关闭</option>
							<option value="low">思考：低</option>
							<option value="high">思考：高</option>
						</select>
					</div>
					<div className="ws-topbar-actions">
						{isRunning ? (
							<button type="button" className="btn ghost" onClick={onCancel}>
								停止
							</button>
						) : (
							<button
								type="button"
								className="btn gold"
								disabled={busy || input.trim().length === 0}
								onClick={() => onSend()}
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
