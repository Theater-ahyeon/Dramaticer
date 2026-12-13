import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useModalFocusTrapRef } from "../lib/modal-focus-trap";
import { useOverlay } from "../lib/overlay-stack";
import type { WorkbenchTab } from "../lib/shell-store";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

interface PaletteCommandItem {
	readonly id: string;
	readonly label: string;
	readonly hint: string;
	readonly keywords: string;
	readonly run: () => void;
}

export function NextCommandPalette() {
	const navigate = useNavigate();
	const {
		shellStore,
		activeStoryId,
		stageMode,
		setStageMode,
		zenMode,
		setZenMode,
		paletteOpen,
		setPaletteOpen,
		playActionsRef,
	} = useNextShell();
	const [query, setQuery] = useState("");
	const modalRef = useRef<HTMLDialogElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);

	const close = useCallback(() => {
		setPaletteOpen(false);
		setQuery("");
	}, [setPaletteOpen]);

	useEffect(() => {
		if (paletteOpen) {
			inputRef.current?.focus();
		}
	}, [paletteOpen]);

	useOverlay({
		id: "next-command-palette",
		open: paletteOpen,
		onClose: close,
		kind: "modal",
	});
	useModalFocusTrapRef(modalRef, paletteOpen);

	const commands = useMemo<readonly PaletteCommandItem[]>(() => {
		const openWb = (tab: WorkbenchTab) => {
			shellStore.setWorkbenchTab(tab, true);
			close();
		};
		const list: PaletteCommandItem[] = [
			{
				id: "nav-shelf",
				label: "前往书架",
				hint: "导航",
				keywords: "shelf 书架 原著",
				run: () => {
					navigate("/");
					close();
				},
			},
			{
				id: "nav-assets",
				label: "前往资产库",
				hint: "导航",
				keywords: "assets 资产 角色 设定库 预设",
				run: () => {
					navigate("/assets");
					close();
				},
			},
			{
				id: "nav-settings",
				label: "前往设置",
				hint: "导航",
				keywords: "settings 设置 模型 外观",
				run: () => {
					navigate("/settings");
					close();
				},
			},
			{
				id: "wb-memory",
				label: "工作台：记忆",
				hint: "Alt+1",
				keywords: "memory 记忆 状态 秘密 百科",
				run: () => openWb("memory"),
			},
			{
				id: "wb-director",
				label: "工作台：导演",
				hint: "Alt+2",
				keywords: "director 导演 走向 伏笔",
				run: () => openWb("director"),
			},
			{
				id: "wb-timeline",
				label: "工作台：时空",
				hint: "Alt+3",
				keywords: "timeline 时空 分支 存档点",
				run: () => openWb("timeline"),
			},
			{
				id: "wb-settings",
				label: "工作台：设定与写作",
				hint: "Alt+4",
				keywords: "lore 设定 写作",
				run: () => openWb("lore"),
			},
			{
				id: "wb-inspector",
				label: "工作台：检视器",
				hint: "Alt+I",
				keywords: "inspector 检视器 trace 上下文 缓存",
				run: () => openWb("inspector"),
			},
			{
				id: "open-assistant",
				label: "打开写作助手",
				hint: "Ctrl+Shift+A",
				keywords: "assistant 助手",
				run: () => {
					playActionsRef.current.openAssistant?.();
					close();
				},
			},
			{
				id: "stage-toggle",
				label: stageMode === "book" ? "切换至剧场排版" : "切换回书卷排版",
				hint: "舞台",
				keywords: "stage book theater 书卷 剧场",
				run: () => {
					setStageMode(stageMode === "book" ? "theater" : "book");
					close();
				},
			},
			{
				id: "zen-toggle",
				label: zenMode ? "退出禅模式" : "进入禅模式",
				hint: "舞台",
				keywords: "zen 禅 沉浸",
				run: () => {
					setZenMode(!zenMode);
					close();
				},
			},
		];

		// §一 / I6：写法不绑定任何组合键，仅通过写作台胶囊或 Ctrl+K 命令面板手动切换。
		if (activeStoryId) {
			list.push(
				{
					id: "mode-fast",
					label: "写法：快速（本故事）",
					hint: "手动切换",
					keywords: "fast 快速 写法",
					run: () => {
						playActionsRef.current.setTurnMode?.("fast");
						close();
					},
				},
				{
					id: "mode-plan",
					label: "写法：规划（本故事）",
					hint: "手动切换",
					keywords: "plan 规划 写法",
					run: () => {
						playActionsRef.current.setTurnMode?.("plan");
						close();
					},
				},
				{
					id: "mode-deep",
					label: "写法：深度（本故事）",
					hint: "手动切换",
					keywords: "deep 深度 写法",
					run: () => {
						playActionsRef.current.setTurnMode?.("deep");
						close();
					},
				},
				{
					id: "story-undo",
					label: "撤销上一步操作",
					hint: "Ctrl+Z",
					keywords: "undo 撤销",
					run: () => {
						playActionsRef.current.undo?.();
						close();
					},
				},
			);
		}
		return list;
	}, [
		activeStoryId,
		close,
		navigate,
		playActionsRef,
		setStageMode,
		setZenMode,
		shellStore,
		stageMode,
		zenMode,
	]);

	if (!paletteOpen) return null;

	const q = query.trim().toLowerCase();
	const filtered = q
		? commands.filter(
				(item) =>
					item.label.toLowerCase().includes(q) ||
					item.keywords.toLowerCase().includes(q),
			)
		: commands;

	return (
		<div
			className="next-modal-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) close();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") close();
			}}
		>
			<dialog
				ref={modalRef}
				open
				aria-modal="true"
				aria-label="命令面板"
				className="next-modal"
				data-testid={NEXT_TESTIDS.paletteDialog}
			>
				<input
					ref={inputRef}
					type="search"
					className="next-input"
					placeholder="输入命令或搜索（例如：写法：深度、检视器、书架）"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && filtered[0] !== undefined) {
							event.preventDefault();
							filtered[0].run();
						}
					}}
					data-testid={NEXT_TESTIDS.paletteInput}
				/>
				<div className="next-stack" aria-label="可用命令">
					{filtered.map((item) => (
						<button
							key={item.id}
							type="button"
							className="next-push-item"
							data-testid={`${NEXT_TESTIDS.paletteItemPrefix}${item.id}`}
							onClick={item.run}
						>
							<span style={{ flex: 1 }}>{item.label}</span>
							<span className="next-badge">{item.hint}</span>
						</button>
					))}
					{filtered.length === 0 ? (
						<p className="next-muted">没有匹配的命令</p>
					) : null}
				</div>
			</dialog>
		</div>
	);
}
