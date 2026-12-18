import { useRef, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import type { PromptItem } from "./preset-codec";

interface RemovedPrompt {
	readonly item: PromptItem;
	readonly position: number;
}

export function PresetPromptEditor({
	prompts,
	onChange,
	busy,
}: {
	readonly prompts: readonly PromptItem[];
	readonly onChange: (items: readonly PromptItem[]) => void;
	readonly busy: boolean;
}) {
	const [selected, select] = useState(prompts[0]?.identifier);
	const [query, setQuery] = useState("");
	const [removed, setRemoved] = useState<readonly RemovedPrompt[]>([]);
	const list = useRef<HTMLElement>(null);
	const editor = useRef<HTMLTextAreaElement>(null);
	const dragId = useRef<string | null>(null);
	const current =
		prompts.find((item) => item.identifier === selected) ?? prompts[0];
	const position = current ? prompts.indexOf(current) : -1;
	const term = query.trim().toLowerCase();
	const matches = prompts
		.map((item, index) => ({ item, index }))
		.filter(
			({ item }) =>
				!term ||
				item.name.toLowerCase().includes(term) ||
				item.identifier.toLowerCase().includes(term) ||
				item.content.toLowerCase().includes(term),
		);
	const tabStop = matches.find(({ item }) => item === current) ?? matches[0];
	const enabled = prompts.filter((item) => item.enabled).length;

	function choose(item: PromptItem, focusEditor = false) {
		select(item.identifier);
		if (focusEditor) requestAnimationFrame(() => editor.current?.focus());
	}
	function focusResult(i: number) {
		const result = matches[i];
		if (!result) return;
		choose(result.item);
		list.current?.querySelectorAll("button")[i]?.focus();
	}
	function revealSelection() {
		requestAnimationFrame(() =>
			list.current
				?.querySelector('[aria-pressed="true"]')
				?.scrollIntoView({ block: "nearest" }),
		);
	}
	function patch(changes: Partial<PromptItem>) {
		onChange(
			prompts.map((item) =>
				item === current ? { ...item, ...changes } : item,
			),
		);
	}
	function move(from: number, to: number) {
		if (busy || from === to || !prompts[from] || !prompts[to]) return;
		const next = [...prompts];
		next.splice(to, 0, ...next.splice(from, 1));
		onChange(next);
		choose(prompts[from]);
		revealSelection();
	}
	function add() {
		const item: PromptItem = {
			identifier: `prompt-${Date.now()}`,
			name: `新提示词 ${prompts.length + 1}`,
			role: "system",
			content: "",
			enabled: true,
		};
		setQuery("");
		onChange([...prompts, item]);
		choose(item, true);
		revealSelection();
	}
	function remove() {
		if (!current) return;
		setRemoved([...removed, { item: current, position }]);
		const next = prompts.filter((p) => p !== current);
		select((next[position] ?? next.at(-1))?.identifier);
		onChange(next);
	}
	function undo() {
		const last = removed.at(-1);
		if (!last) return;
		setRemoved(removed.slice(0, -1));
		const next = [...prompts];
		next.splice(last.position, 0, last.item);
		setQuery("");
		onChange(next);
		choose(last.item);
		revealSelection();
	}
	return (
		<fieldset
			className="preset-prompts"
			disabled={busy}
			data-prompt-count={prompts.length}
		>
			<legend>提示词编排</legend>
			<div className="preset-prompt-head">
				<span className="studio-sub">
					已启用 {enabled} / {prompts.length} 条
				</span>
				{removed.length ? (
					<button
						type="button"
						className="studio-btn"
						data-testid={NEXT_TESTIDS.studioPresetsPromptUndo}
						onClick={undo}
					>
						撤销移除
					</button>
				) : null}
				<button type="button" className="studio-btn" onClick={add}>
					添加条目
				</button>
			</div>
			<div className="preset-prompt-columns">
				<div className="preset-prompt-index">
					<input
						className="studio-input"
						type="search"
						aria-label="查找提示词"
						placeholder="查找名称或内容"
						value={query}
						onChange={(e) => setQuery(e.currentTarget.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Enter" && matches[0]) {
								e.preventDefault();
								choose(matches[0].item, true);
							}
							if (e.key === "ArrowDown") {
								e.preventDefault();
								focusResult(0);
							}
							if (e.key === "Escape" && query) {
								e.preventDefault();
								e.stopPropagation();
								setQuery("");
							}
						}}
					/>
					<section
						className="preset-prompt-list"
						ref={list}
						aria-label="提示词列表"
					>
						{!matches.length && (
							<p className="studio-sub">
								{term ? "没有匹配的提示词" : "添加一条提示词开始编排"}
							</p>
						)}
						{matches.map((entry, i) => {
							const { item, index } = entry;
							return (
								<button
									key={item.identifier}
									type="button"
									className="preset-prompt-choice"
									aria-pressed={item === current}
									title={item.name}
									tabIndex={tabStop === entry ? 0 : -1}
									onClick={() => choose(item)}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											choose(item, true);
											return;
										}
										const positions: Partial<Record<string, number>> = {
											ArrowDown: i + 1,
											ArrowUp: i - 1,
											Home: 0,
											End: matches.length - 1,
										};
										const to = positions[e.key];
										if (to !== undefined) {
											e.preventDefault();
											focusResult(to);
										}
									}}
									draggable={!busy}
									onDragStart={() => {
										dragId.current = item.identifier;
									}}
									onDragEnd={() => {
										dragId.current = null;
									}}
									onDragOver={(e) => e.preventDefault()}
									onDrop={(e) => {
										e.preventDefault();
										move(
											prompts.findIndex((p) => p.identifier === dragId.current),
											index,
										);
										dragId.current = null;
									}}
								>
									<span className="preset-ordinal">{index + 1}</span>
									<span className="studio-item-name">
										{item.name || "未命名条目"}
									</span>
									{!item.enabled && (
										<span className="studio-item-sub">停用</span>
									)}
								</button>
							);
						})}
					</section>
				</div>
				{current ? (
					<div className="preset-prompt-fields">
						<div className="preset-prompt-name">
							<label className="studio-field">
								条目名称
								<input
									className="studio-input"
									value={current.name}
									onChange={(e) => patch({ name: e.target.value })}
								/>
							</label>
							<label className="studio-field">
								消息角色
								<select
									className="studio-select"
									value={current.role}
									onChange={(e) =>
										patch({ role: e.target.value as PromptItem["role"] })
									}
								>
									<option value="system">系统</option>
									<option value="user">玩家</option>
									<option value="assistant">助手</option>
								</select>
							</label>
						</div>
						<label className="studio-field preset-content">
							提示词内容
							<textarea
								className="studio-textarea"
								ref={editor}
								placeholder={
									current.marker
										? "此处由故事内容自动填入"
										: "输入这条提示词的内容"
								}
								value={current.content}
								onChange={(e) => patch({ content: e.target.value })}
							/>
						</label>
						<div className="preset-prompt-tools">
							<label className="studio-check">
								<input
									type="checkbox"
									checked={current.enabled}
									onChange={(e) => patch({ enabled: e.target.checked })}
								/>
								启用
							</label>
							<button
								type="button"
								className="studio-btn"
								aria-label="上移条目"
								disabled={position === 0}
								onClick={() => move(position, position - 1)}
							>
								上移
							</button>
							<button
								type="button"
								className="studio-btn"
								aria-label="下移条目"
								disabled={position === prompts.length - 1}
								onClick={() => move(position, position + 1)}
							>
								下移
							</button>
							<button
								type="button"
								className="studio-btn"
								data-testid={NEXT_TESTIDS.studioPresetsPromptDeleteBtn}
								onClick={remove}
							>
								移除条目
							</button>
						</div>
					</div>
				) : null}
			</div>
		</fieldset>
	);
}
