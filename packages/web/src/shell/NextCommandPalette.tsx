import {
	type KeyboardEvent as ReactKeyboardEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { useModalFocusTrapRef } from "../lib/modal-focus-trap";
import { useOverlay } from "../lib/overlay-stack";
import type { WorkbenchTab } from "../lib/shell-store";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";
import { useStoryWorkbenchNavigation } from "./workbench-navigation";

function paletteOptionId(id: string): string {
	return `next-palette-option-${id}`;
}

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
		stageMode,
		setStageMode,
		zenMode,
		setZenMode,
		paletteOpen,
		setPaletteOpen,
		playActionsRef,
	} = useNextShell();
	const { storyId, openTab } = useStoryWorkbenchNavigation();
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const modalRef = useRef<HTMLDialogElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);

	const close = useCallback(() => {
		setPaletteOpen(false);
		setQuery("");
		setActiveIndex(0);
	}, [setPaletteOpen]);

	useOverlay({
		id: "next-command-palette",
		open: paletteOpen,
		onClose: close,
		kind: "modal",
	});
	useModalFocusTrapRef(modalRef, paletteOpen);

	useEffect(() => {
		if (paletteOpen) {
			inputRef.current?.focus();
		}
	}, [paletteOpen]);

	const commands = useMemo<readonly PaletteCommandItem[]>(() => {
		const openWb = (tab: WorkbenchTab) => {
			openTab(tab);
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
		];

		if (storyId !== null) {
			list.push(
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
					keywords: "lore 设定 写作 导入世界书 附加世界书 绑定预设",
					run: () => openWb("lore"),
				},
				{
					id: "story-prefs",
					label: "调整故事设置",
					hint: "上下文预算 · 工具上限",
					keywords: "上下文预算 深度工具调用上限 字量 记不住 预算",
					run: () => {
						navigate(`/stories/${encodeURIComponent(storyId)}/prefs`);
						close();
					},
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
					hint: "当前故事",
					keywords: "assistant 助手",
					run: () => {
						playActionsRef.current.openAssistant?.();
						close();
					},
				},
			);
		}

		list.push(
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
		);

		// §一 / I6：写法不绑定任何组合键，仅通过写作台胶囊或 Ctrl+K 命令面板手动切换。
		if (storyId !== null) {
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
		close,
		navigate,
		openTab,
		playActionsRef,
		setStageMode,
		setZenMode,
		stageMode,
		storyId,
		zenMode,
	]);

	const q = query.trim().toLowerCase();
	const filtered = q
		? commands.filter(
				(item) =>
					item.label.toLowerCase().includes(q) ||
					item.keywords.toLowerCase().includes(q),
			)
		: commands;
	const effectiveIndex =
		filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
	const activeItem = effectiveIndex >= 0 ? filtered[effectiveIndex] : undefined;

	useEffect(() => {
		if (!paletteOpen || activeItem === undefined) return;
		const option = document.getElementById(paletteOptionId(activeItem.id));
		if (option !== null && typeof option.scrollIntoView === "function") {
			option.scrollIntoView({ block: "nearest" });
		}
	}, [activeItem, paletteOpen]);

	const moveActive = (delta: 1 | -1) => {
		if (filtered.length === 0) return;
		setActiveIndex((previous) => {
			const current = Math.min(previous, filtered.length - 1);
			return (current + delta + filtered.length) % filtered.length;
		});
	};

	const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
		const native = event.nativeEvent;
		if (
			native.isComposing ||
			native.keyCode === 229 ||
			event.key === "Process"
		) {
			return;
		}
		if (event.key === "ArrowDown") {
			event.preventDefault();
			moveActive(1);
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			moveActive(-1);
			return;
		}
		if (event.key === "Home") {
			event.preventDefault();
			if (filtered.length > 0) setActiveIndex(0);
			return;
		}
		if (event.key === "End") {
			event.preventDefault();
			if (filtered.length > 0) setActiveIndex(filtered.length - 1);
			return;
		}
		if (event.key === "Enter") {
			if (activeItem === undefined) return;
			event.preventDefault();
			activeItem.run();
		}
	};

	if (!paletteOpen) return null;

	return (
		<div className="next-modal-backdrop">
			<button
				type="button"
				className="next-modal-backdrop-dismiss"
				aria-label="关闭命令面板"
				tabIndex={-1}
				onClick={close}
			/>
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
					aria-label="搜索命令"
					className="next-input"
					placeholder={
						storyId
							? "查找操作，如切换写法、上下文预算"
							: "前往书架、资产库或设置"
					}
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={handleInputKeyDown}
					data-testid={NEXT_TESTIDS.paletteInput}
				/>
				<div className="next-muted next-command-hint">
					↑ ↓ 选择　Enter 执行　Esc 关闭
				</div>
				<div className="next-stack">
					{filtered.map((item, index) => (
						<button
							key={item.id}
							id={paletteOptionId(item.id)}
							type="button"
							aria-current={index === effectiveIndex ? "true" : undefined}
							className="next-push-item"
							data-testid={`${NEXT_TESTIDS.paletteItemPrefix}${item.id}`}
							onMouseEnter={() => setActiveIndex(index)}
							onClick={item.run}
						>
							<span style={{ flex: 1 }}>{item.label}</span>
							<span className="next-badge">{item.hint}</span>
						</button>
					))}
				</div>
				<output
					className={filtered.length === 0 ? "next-muted" : "next-sr-only"}
					aria-live="polite"
				>
					{activeItem === undefined
						? "没有匹配的命令"
						: `当前命令：${activeItem.label}，共 ${filtered.length} 项`}
				</output>
				{!activeItem && (
					<button
						className="next-btn"
						type="button"
						onClick={() => {
							setQuery("");
							setActiveIndex(0);
							inputRef.current?.focus();
						}}
					>
						清空搜索
					</button>
				)}
			</dialog>
		</div>
	);
}
