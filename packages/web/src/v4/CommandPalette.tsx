import type {
	GlobalSearchHitView,
	GlobalSearchResponse,
	StoryView,
} from "@dramaticer/protocol";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { api, isAbortError } from "../api";
import {
	resolveGlobalSearchHitPath,
	splitSearchHighlight,
} from "../api/search";
import { travel } from "./stage";
import { isImeComposing } from "./ui";

/**
 * 判断命令面板搜索命中行是否需要单独渲染 `hit.title`：
 * 正文命中行已有「第 N 楼」胶囊与右侧「正文」标签，隐藏默认拼接的「第 N 楼 · 正文」避免三重重复。
 */
export function shouldShowPaletteHitTitle(
	hit: Pick<GlobalSearchHitView, "kind" | "floorNo" | "title">,
): boolean {
	const trimmed = hit.title.trim();
	if (trimmed === "") return false;
	if (hit.kind === "prose" && hit.floorNo !== null) {
		const redundant = new RegExp(
			`^第\\s*${hit.floorNo}\\s*楼(?:\\s*[·•\\-—:：]?\\s*正文)?$`,
		);
		if (redundant.test(trimmed)) return false;
	}
	return true;
}

function renderSearchHighlight(text: string, query: string): ReactNode {
	const parts = splitSearchHighlight(text, query);
	return parts.map(([segment, matched], idx) =>
		matched ? (
			<mark
				key={`${idx}-${segment}`}
				style={{
					background: "var(--cinnabar-wash)",
					color: "var(--cinnabar-ink)",
					borderRadius: 3,
					padding: "0 2px",
				}}
			>
				{segment}
			</mark>
		) : (
			<span key={`${idx}-${segment}`}>{segment}</span>
		),
	);
}

/** 命令面板里除了跳转之外的动作，由当前页面登记。 */
export interface PaletteCommand {
	readonly label: string;
	readonly run: () => void;
}

const pageCommands = new Set<() => readonly PaletteCommand[]>();

/** 页面登记自己的命令；卸载时取消。 */
export function usePaletteCommands(
	provider: () => readonly PaletteCommand[],
): void {
	useEffect(() => {
		pageCommands.add(provider);
		return () => {
			pageCommands.delete(provider);
		};
	}, [provider]);
}

export interface ParsedAssistantPaletteQuery {
	readonly prompt: string;
	readonly explicit: boolean;
}

/** 解析命令面板中的自然语言助手指令：支持 `>` / `?` 前缀或 3 字以上自然语言输入。 */
export function parseAssistantPaletteQuery(
	raw: string,
): ParsedAssistantPaletteQuery | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	if (
		trimmed.startsWith(">") ||
		trimmed.startsWith("?") ||
		trimmed.startsWith("？")
	) {
		const stripped = trimmed.slice(1).trim();
		return stripped.length > 0 ? { prompt: stripped, explicit: true } : null;
	}
	if (trimmed.length >= 3) {
		return { prompt: trimmed, explicit: false };
	}
	return null;
}

export interface CommandPaletteProps {
	readonly activeStoryId: string | null;
	readonly storyId: string | null;
	readonly base: string | null;
	readonly onClose: () => void;
	readonly onOpenAssistant: () => void;
	readonly onRunAssistantPrompt?: (prompt: string) => void;
	readonly onOpenInspector: () => void;
	readonly onExplainFloor?: () => void;
	readonly onOpenShortcuts: () => void;
	readonly initialQuery?: string;
}

/** 全局命令面板与 200ms 防抖跨故事全文检索弹层。 */
export function CommandPalette({
	activeStoryId,
	storyId,
	base,
	onClose,
	onOpenAssistant,
	onRunAssistantPrompt,
	onOpenInspector,
	onExplainFloor,
	onOpenShortcuts,
	initialQuery = "",
}: CommandPaletteProps) {
	const navigate = useNavigate();
	const [query, setQuery] = useState(initialQuery);
	const [selected, setSelected] = useState(0);
	const [paletteStories, setPaletteStories] = useState<readonly StoryView[]>(
		[],
	);
	const [paletteSearch, setPaletteSearch] =
		useState<GlobalSearchResponse | null>(null);
	const [paletteSearching, setPaletteSearching] = useState(false);
	const palListRef = useRef<HTMLUListElement | null>(null);

	// 命令面板打开时拉取故事列表用于快速切换。
	useEffect(() => {
		let active = true;
		api
			.listStories()
			.then((list) => {
				if (active) setPaletteStories(list);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	// 命令面板输入关键词时，200ms 防抖发起跨故事全局全文检索（故事正文 / 记忆百科 / 世界设定）。
	useEffect(() => {
		const trimmed = query.trim();
		if (trimmed.length === 0) {
			setPaletteSearch(null);
			setPaletteSearching(false);
			return;
		}
		setPaletteSearching(true);
		const controller = new AbortController();
		const timer = window.setTimeout(() => {
			api
				.globalSearch(trimmed, { limit: 30, signal: controller.signal })
				.then((result) => {
					if (controller.signal.aborted) return;
					setPaletteSearch(result);
					setPaletteSearching(false);
				})
				.catch((error: unknown) => {
					if (controller.signal.aborted || isAbortError(error)) return;
					setPaletteSearch(null);
					setPaletteSearching(false);
				});
		}, 200);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [query]);

	// 方向键切换命令面板选项时自动滚入视口。
	useEffect(() => {
		const item = palListRef.current?.querySelector<HTMLElement>(
			`[data-pal-idx="${selected}"]`,
		);
		item?.scrollIntoView({ block: "nearest" });
	}, [selected]);

	const commands = useMemo(() => {
		const visit = (path: string) => travel(path, () => navigate(path));
		const list: { id: string; label: string; kind: string; run: () => void }[] =
			[
				{ id: "go:/", label: "去书架", kind: "前往", run: () => visit("/") },
				{
					id: "go:/worldsmith",
					label: "创世工坊 · 对话共创世界",
					kind: "前往",
					run: () => visit("/worldsmith"),
				},
				{
					id: "go:/canon",
					label: "原著 · 导入与分章",
					kind: "前往",
					run: () => visit("/canon"),
				},
				{
					id: "act:inspector",
					label: "打开检视器",
					kind: "执行",
					run: onOpenInspector,
				},
				{
					id: "act:shortcuts",
					label: "键盘快捷键一览",
					kind: "帮助",
					run: onOpenShortcuts,
				},
				{
					id: "go:/settings",
					label: "全局设置 · 模型与渠道",
					kind: "前往",
					run: () => visit("/settings"),
				},
			];
		if (activeStoryId !== null) {
			list.push({
				id: "act:assistant",
				label: "打开助手",
				kind: "执行",
				run: onOpenAssistant,
			});
			if (onExplainFloor !== undefined) {
				list.push({
					id: "act:explain-floor",
					label: "解释这一楼 · 本轮 Prompt 与缓存明细",
					kind: "诊断",
					run: onExplainFloor,
				});
			}
		}
		if (base !== null) {
			const go = (label: string, path: string) =>
				list.push({
					id: `story:${path}`,
					label,
					kind: "前往",
					run: () => visit(`${base}/${path}`),
				});
			go("当前故事", "play");
			go("世界与记忆 · 人物与实体", "memory");
			go("世界与记忆 · 局面与台账（此刻局面）", "memory?tab=state");
			go("世界与记忆 · 关系与秘密", "memory?tab=graph");
			go("世界与记忆 · 时间线与原著", "memory?tab=line");
			go("世界与记忆 · 偏好守则", "memory?tab=rule");
			go("打开剧情走向", "outline");
			go("设定与兼容 · 世界图谱", "lore");
			go("创作设置 · 写作", "prefs");
			go("兼容与扩展 · 功能", "prefs?tab=feat");
			go("兼容与扩展 · 高级", "prefs?tab=adv");
		}
		for (const story of paletteStories) {
			if (story.id === storyId) continue;
			list.push({
				id: `switch:${story.id}`,
				label: `打开故事 · ${story.title}`,
				kind: "故事",
				run: () => visit(`/stories/${encodeURIComponent(story.id)}/play`),
			});
		}
		let pageIdx = 0;
		for (const provider of pageCommands) {
			for (const command of provider()) {
				list.push({
					id: `page:${pageIdx++}:${command.label}`,
					label: command.label,
					kind: "执行",
					run: command.run,
				});
			}
		}
		const parsed = parseAssistantPaletteQuery(query);
		const text = (
			parsed?.explicit ? parsed.prompt : query.trim()
		).toLowerCase();
		const filtered =
			text === ""
				? list
				: list.filter((command) => command.label.toLowerCase().includes(text));
		if (
			parsed !== null &&
			activeStoryId !== null &&
			onRunAssistantPrompt !== undefined
		) {
			const assistantCmd = {
				id: "act:assistant-prompt",
				label: `交给助手执行：${parsed.prompt}`,
				kind: parsed.explicit ? "助手指令" : "自然语言动作",
				run: () => onRunAssistantPrompt(parsed.prompt),
			};
			return parsed.explicit || filtered.length === 0
				? [assistantCmd, ...filtered]
				: [...filtered, assistantCmd];
		}
		return filtered;
	}, [
		activeStoryId,
		base,
		navigate,
		query,
		paletteStories,
		storyId,
		onOpenAssistant,
		onRunAssistantPrompt,
		onOpenInspector,
		onExplainFloor,
		onOpenShortcuts,
	]);

	const paletteActions = useMemo(() => {
		const visit = (path: string) => travel(path, () => navigate(path));
		const actionsList: (() => void)[] = commands.map((command) => command.run);
		if (paletteSearch !== null) {
			for (const group of paletteSearch.groups) {
				for (const hit of group.hits) {
					const targetPath = resolveGlobalSearchHitPath(hit);
					actionsList.push(() => visit(targetPath));
				}
			}
		}
		return actionsList;
	}, [commands, paletteSearch, navigate]);

	useEffect(() => {
		setSelected((value) =>
			paletteActions.length === 0
				? 0
				: Math.min(value, paletteActions.length - 1),
		);
	}, [paletteActions.length]);

	const run = (index: number) => {
		const action = paletteActions[index];
		if (action === undefined) return;
		onClose();
		action();
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框与全局监听里处理
		<div
			className="scrim pal-scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div
				className="pal"
				// biome-ignore lint/a11y/useSemanticElements: 面板随状态挂载，不用 dialog 元素的开合接口
				role="dialog"
				aria-modal="true"
				aria-label="命令面板"
			>
				<div className="pal-head">
					<input
						// biome-ignore lint/a11y/noAutofocus: 面板打开就是为了输入
						autoFocus
						aria-label="搜索页面、动作、故事正文、记忆与设定"
						placeholder="搜索页面/正文，或输入自然语言指令（> / ? 交给助手）"
						autoComplete="off"
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setSelected(0);
						}}
						onKeyDown={(event) => {
							if (isImeComposing(event)) return;
							if (event.key === "Escape") {
								event.preventDefault();
								onClose();
								return;
							}
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setSelected((value) =>
									paletteActions.length === 0
										? 0
										: Math.min(value + 1, paletteActions.length - 1),
								);
							}
							if (event.key === "ArrowUp") {
								event.preventDefault();
								setSelected((value) => Math.max(value - 1, 0));
							}
							if (event.key === "Enter") {
								event.preventDefault();
								run(selected);
							}
						}}
					/>
					<button
						type="button"
						className="btn ghost sm pal-close"
						aria-label="关闭命令面板"
						onClick={onClose}
					>
						关闭
					</button>
				</div>
				<ul ref={palListRef} aria-label="命令与跨故事检索结果">
					{query.trim().length > 0 &&
					commands.length > 0 &&
					(paletteSearch?.groups.length ?? 0) > 0 ? (
						<li
							key="hdr:commands"
							role="presentation"
							style={{
								minHeight: 28,
								padding: "6px 14px 4px",
								cursor: "default",
								pointerEvents: "none",
								fontSize: "var(--t-xs)",
								color: "var(--muted)",
								fontWeight: 600,
							}}
						>
							<span>导航与操作</span>
							<small>{commands.length}</small>
						</li>
					) : null}
					{commands.map((command, index) => (
						// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框里处理
						// biome-ignore lint/a11y/useFocusableInteractive: 焦点留在输入框，用方向键选
						<li
							key={command.id}
							data-pal-idx={index}
							data-testid={
								command.id === "act:assistant-prompt"
									? "palette-assistant-action"
									: command.id === "act:explain-floor"
										? "palette-explain-floor"
										: undefined
							}
							// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 原型的列表结构
							// biome-ignore lint/a11y/useSemanticElements: 原型的列表结构
							role="option"
							aria-selected={index === selected}
							style={{ "--n": Math.min(index, 12) } as CSSProperties}
							onMouseEnter={() => setSelected(index)}
							onClick={() => run(index)}
						>
							<span>{command.label}</span>
							<small
								className={
									command.id === "act:assistant-prompt"
										? "pill gold"
										: undefined
								}
							>
								{command.kind}
							</small>
						</li>
					))}
					{(() => {
						if (paletteSearch === null || paletteSearch.groups.length === 0) {
							return null;
						}
						const nodes: ReactNode[] = [];
						let flatIdx = commands.length;
						for (const group of paletteSearch.groups) {
							nodes.push(
								<li
									key={`hdr:${group.key}`}
									role="presentation"
									style={{
										minHeight: 28,
										padding: "8px 14px 4px",
										cursor: "default",
										pointerEvents: "none",
										fontSize: "var(--t-xs)",
										color: "var(--muted)",
										fontWeight: 600,
									}}
								>
									<span>{group.label}</span>
									<small>{group.hits.length}</small>
								</li>,
							);
							for (const hit of group.hits) {
								const itemIndex = flatIdx;
								flatIdx += 1;
								const kindTag =
									hit.kind === "prose"
										? "正文"
										: hit.kind === "entity"
											? "百科"
											: hit.kind === "world_axiom"
												? "公理"
												: "设定";
								nodes.push(
									// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框里处理
									// biome-ignore lint/a11y/useFocusableInteractive: 焦点留在输入框，用方向键选
									<li
										key={hit.id}
										data-pal-idx={itemIndex}
										// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 原型的列表结构
										// biome-ignore lint/a11y/useSemanticElements: 原型的列表结构
										role="option"
										aria-selected={itemIndex === selected}
										onMouseEnter={() => setSelected(itemIndex)}
										onClick={() => run(itemIndex)}
									>
										<div
											style={{
												flex: 1,
												minWidth: 0,
												display: "grid",
												gap: 3,
											}}
										>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													gap: 6,
													flexWrap: "wrap",
												}}
											>
												<span className="lib-badge">{hit.storyTitle}</span>
												{hit.floorNo !== null ? (
													<span className="pill">第 {hit.floorNo} 楼</span>
												) : null}
												{shouldShowPaletteHitTitle(hit) ? (
													<span>
														{renderSearchHighlight(
															hit.title,
															paletteSearch.query,
														)}
													</span>
												) : null}
											</div>
											{hit.snippet.length > 0 ? (
												<span
													style={{
														fontSize: "var(--t-xs)",
														color: "var(--muted)",
														overflow: "hidden",
														textOverflow: "ellipsis",
														whiteSpace: "nowrap",
													}}
												>
													{renderSearchHighlight(
														hit.snippet,
														paletteSearch.query,
													)}
												</span>
											) : null}
										</div>
										<small>{kindTag}</small>
									</li>,
								);
							}
						}
						return nodes;
					})()}
				</ul>
				{paletteActions.length === 0 ? (
					<p className="none">
						{paletteSearching ? "正在跨故事检索…" : "没有结果"}
					</p>
				) : null}
				<footer>
					<span>
						<span className="kbd">↑</span>
						<span className="kbd">↓</span> 选择
					</span>
					<span>
						<span className="kbd">Enter</span>{" "}
						{paletteSearching ? "检索中…" : "跳转 / 执行"}
					</span>
					<span>
						<span className="kbd">Esc</span> 关闭
					</span>
				</footer>
			</div>
		</div>
	);
}
