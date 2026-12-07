import type {
	ChannelsUpdateRequest,
	ChannelsView,
	PersonaDto,
} from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { personasApi } from "../api/personas-api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import type { BranchOption } from "./branch-tree";

const ReadingPrefsPopover = lazy(() =>
	import("./ReadingPrefsPopover").then((m) => ({
		default: m.ReadingPrefsPopover,
	})),
);
import { ShortcutsDialog, isShortcutInputTarget } from "./ShortcutsDialog";
import { StoryStatsDialog } from "./StoryStatsDialog";
import {
	exportStoryBookFile,
	exportStoryCardFile,
	exportStoryChatFile,
	exportStoryEpubFile,
	exportStoryMdZipFile,
	exportStoryPackFile,
	exportStoryTxtFile,
} from "./story-export";
import { Cover, TLink, errorText, isImeComposing, useToast } from "./ui";

const MODE_LABELS: Readonly<Record<string, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

/** 基于现有渠道视图生成仅替换正文写作模型（writer 岗位）的保存请求，不改动其他岗位与渠道配置。 */
export function buildWriterRoleUpdate(
	view: ChannelsView,
	nextWriterAlias: string,
): ChannelsUpdateRequest | null {
	const target = view.models.find(
		(model) => model.alias === nextWriterAlias && model.enabled,
	);
	if (target === undefined) return null;
	const channels: Record<string, ChannelsUpdateRequest["channels"][string]> =
		{};
	for (const channel of view.channels) {
		channels[channel.id] = {
			api: channel.api,
			baseUrl: channel.baseUrl,
			apiKeyEnv: channel.apiKeyEnv ?? "",
			requestsPerMinute: channel.requestsPerMinute,
			maxRetries: channel.maxRetries,
			retryBaseDelayMs: channel.retryBaseDelayMs,
			timeoutMs: channel.timeoutMs,
			cacheRetention: channel.cacheRetention ?? "short",
		};
	}
	const models: Record<string, ChannelsUpdateRequest["models"][string]> = {};
	for (const model of view.models) {
		models[model.alias] = {
			id: model.id,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			reasoning: model.reasoning,
			enabled: model.enabled,
			channels: [...model.channels],
		};
	}
	const embeddings: Record<
		string,
		ChannelsUpdateRequest["embeddings"][string]
	> = {};
	for (const embedding of view.embeddings) {
		embeddings[embedding.id] = {
			api: embedding.api,
			baseUrl: embedding.baseUrl,
			apiKeyEnv: embedding.apiKeyEnv ?? "",
			model: embedding.model,
			dimensions: embedding.dimensions,
			batchSize: embedding.batchSize,
			requestsPerMinute: embedding.requestsPerMinute,
			maxRetries: embedding.maxRetries,
			retryBaseDelayMs: embedding.retryBaseDelayMs,
			timeoutMs: embedding.timeoutMs,
		};
	}
	return {
		channels,
		models,
		embeddings,
		roles: {
			...view.configuredRoles,
			writer: nextWriterAlias,
		},
	};
}

export interface ActiveStoryPersonaInfo {
	readonly label: string;
	readonly activePersonaId: string | null;
	readonly isCustom: boolean;
}

/** 根据当前故事 `settings.persona` 与全局人设库解析展示名称与高亮状态。 */
export function resolveActiveStoryPersona(
	storyPersona: string | null | undefined,
	personas: readonly PersonaDto[],
	preferredId?: string | null,
): ActiveStoryPersonaInfo {
	const trimmed = storyPersona?.trim() ?? "";
	if (trimmed.length === 0) {
		return { label: "未指定人设", activePersonaId: null, isCustom: false };
	}
	if (preferredId !== null && preferredId !== undefined) {
		const preferred = personas.find(
			(item) => item.id === preferredId && item.description.trim() === trimmed,
		);
		if (preferred !== undefined) {
			return {
				label: preferred.name,
				activePersonaId: preferred.id,
				isCustom: false,
			};
		}
	}
	const matched = personas.find((item) => item.description.trim() === trimmed);
	if (matched !== undefined) {
		return {
			label: matched.name,
			activePersonaId: matched.id,
			isCustom: false,
		};
	}
	const normalized = trimmed.replace(/\s+/g, " ");
	const snippet = normalized.slice(0, 14);
	return {
		label: `自定义：${snippet}${normalized.length > 14 ? "…" : ""}`,
		activePersonaId: null,
		isCustom: true,
	};
}

export function PlayHeader({
	storyId,
	title,
	branches,
	headNodeId,
	floorCount,
	busy,
	dockOpen,
	desktopDockCollapsed = false,
	writerModelLabel,
	mode = "fast",
	recap,
	visualStageEnabled = false,
	stageModeOpen = false,
	searchOpen = false,
	bookmarkCount = 0,
	readPrefsOpen = false,
	onToggleStageMode,
	onToggleDesktopDock,
	onToggleSearch,
	onOpenBookmarks,
	onToggleReadPrefs,
	onCloseReadPrefs,
	onSwitchBranch,
	onOpenTree,
	onOpenDock,
	onReloadStory,
}: {
	readonly storyId: string;
	readonly title: string;
	readonly branches: readonly BranchOption[];
	readonly headNodeId: string | null | undefined;
	readonly treeNodeCount: number;
	readonly floorCount: number;
	readonly busy: boolean;
	readonly dockOpen: boolean;
	readonly desktopDockCollapsed?: boolean;
	readonly writerModelLabel?: string | null;
	readonly mode?: string;
	readonly recap: string | null | undefined;
	readonly visualStageEnabled?: boolean;
	readonly stageModeOpen?: boolean;
	readonly searchOpen?: boolean;
	readonly bookmarkCount?: number;
	readonly readPrefsOpen?: boolean;
	readonly onToggleStageMode?: () => void;
	readonly onToggleDesktopDock?: () => void;
	readonly onToggleSearch?: () => void;
	readonly onOpenBookmarks?: () => void;
	readonly onToggleReadPrefs?: () => void;
	readonly onCloseReadPrefs?: () => void;
	readonly onSwitchBranch: (leafId: string) => Promise<void>;
	readonly onOpenTree: () => void;
	readonly onOpenDock: () => void;
	readonly onReloadStory: () => void;
}) {
	const navigate = useNavigate();
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const [headMenu, setHeadMenu] = useState(false);
	const [exportGroupOpen, setExportGroupOpen] = useState(false);
	const [mobileModelOpen, setMobileModelOpen] = useState(false);
	const [personaMenuOpen, setPersonaMenuOpen] = useState(false);
	const [personas, setPersonas] = useState<readonly PersonaDto[] | null>(null);
	const [defaultPersonaId, setDefaultPersonaId] = useState<string | null>(null);
	const [storyPersona, setStoryPersona] = useState<string | null | undefined>(
		undefined,
	);
	const [preferredPersonaId, setPreferredPersonaId] = useState<string | null>(
		null,
	);
	const [personaLoading, setPersonaLoading] = useState(false);
	const [personaError, setPersonaError] = useState<string | null>(null);
	const [switchingPersonaId, setSwitchingPersonaId] = useState<string | null>(
		null,
	);
	const personaLoadSeqRef = useRef(0);
	const [modelMenuOpen, setModelMenuOpen] = useState(false);
	const [channelsView, setChannelsView] = useState<ChannelsView | null>(null);
	const [modelsLoading, setModelsLoading] = useState(false);
	const [modelsError, setModelsError] = useState<string | null>(null);
	const [switchingAlias, setSwitchingAlias] = useState<string | null>(null);
	const [localModelLabel, setLocalModelLabel] = useState<string | null>(null);
	const [renaming, setRenaming] = useState(false);
	const [renameDraft, setRenameDraft] = useState("");
	const [renameBusy, setRenameBusy] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [zenMode, setZenMode] = useState(false);
	const [statsOpen, setStatsOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部菜单与沉浸态
	useEffect(() => {
		personaLoadSeqRef.current += 1;
		setHeadMenu(false);
		setExportGroupOpen(false);
		setMobileModelOpen(false);
		setPersonaMenuOpen(false);
		setStoryPersona(undefined);
		setPreferredPersonaId(null);
		setPersonaError(null);
		setModelMenuOpen(false);
		setLocalModelLabel(null);
		setRenaming(false);
		setConfirmRemove(false);
		setZenMode(false);
		setStatsOpen(false);
		setShortcutsOpen(false);
	}, [storyId]);

	// 沉浸阅读仅作用于当前游玩页会话，离开页面或退出时自动还原，不持久化以免误锁界面。
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		if (zenMode) root.setAttribute("data-zen", "1");
		else root.removeAttribute("data-zen");
		return () => {
			root.removeAttribute("data-zen");
		};
	}, [zenMode]);

	// 沉浸模式下按 Escape 退出沉浸（若有更上层弹窗/抽屉打开，先交由其处理）。
	useEffect(() => {
		if (!zenMode) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				isImeComposing(event) ||
				event.defaultPrevented ||
				event.key !== "Escape"
			) {
				return;
			}
			if (shortcutsOpen || statsOpen) return;
			if (
				typeof document !== "undefined" &&
				document.querySelector(
					"dialog[open], .scrim, .branch-drawer, .image-zoom, .sel-rewrite-pop, .inspscrim, .inspector, .dockwrap.open",
				) !== null
			) {
				return;
			}
			event.preventDefault();
			setZenMode(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [zenMode, shortcutsOpen, statsOpen]);

	// 游玩页全局 ? 键唤起快捷键速查（捕获阶段拦截避免与外壳重复弹窗；输入焦点内不误触）。
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				isImeComposing(event) ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				event.key !== "?"
			) {
				return;
			}
			if (
				isShortcutInputTarget(event.target) ||
				isShortcutInputTarget(
					typeof document !== "undefined" ? document.activeElement : null,
				)
			) {
				return;
			}
			event.preventDefault();
			setHeadMenu(false);
			setModelMenuOpen(false);
			setStatsOpen(false);
			setShortcutsOpen((value) => !value);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 父级刷新后同步最新正文模型展示
	useEffect(() => {
		setLocalModelLabel(null);
	}, [writerModelLabel]);

	const loadChannelsForQuickSwitch = useCallback(() => {
		setModelsLoading(true);
		setModelsError(null);
		void api
			.getChannels()
			.then((view) => {
				setChannelsView(view);
			})
			.catch((error: unknown) => {
				setModelsError(errorText(error));
			})
			.finally(() => {
				setModelsLoading(false);
			});
	}, []);

	useEffect(() => {
		if (!modelMenuOpen) return;
		loadChannelsForQuickSwitch();
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event) || event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setModelMenuOpen(false);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target !== null && target.closest(".head-status-wrap") === null) {
				setModelMenuOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [modelMenuOpen, loadChannelsForQuickSwitch]);

	const selectWriterModel = async (alias: string) => {
		if (channelsView === null || switchingAlias !== null) return;
		if (channelsView.roles.writer === alias) {
			setModelMenuOpen(false);
			setMobileModelOpen(false);
			setHeadMenu(false);
			return;
		}
		const request = buildWriterRoleUpdate(channelsView, alias);
		if (request === null) {
			toast("该模型当前不可用");
			return;
		}
		setSwitchingAlias(alias);
		try {
			const saved = await api.updateChannels(request);
			setChannelsView(saved);
			const chosen = saved.models.find((item) => item.alias === alias);
			setLocalModelLabel(chosen?.id ?? alias);
			setModelMenuOpen(false);
			setMobileModelOpen(false);
			setHeadMenu(false);
			toast(`正文模型已切换为 ${chosen?.id ?? alias}`);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSwitchingAlias(null);
		}
	};

	const loadPersonasForQuickSwitch = useCallback(() => {
		const seq = ++personaLoadSeqRef.current;
		setPersonaLoading(true);
		setPersonaError(null);
		void Promise.all([personasApi.listPersonas(), api.getSettings(storyId)])
			.then(([listRes, settings]) => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonas(listRes.personas);
				setDefaultPersonaId(listRes.defaultPersonaId ?? null);
				setStoryPersona(settings.persona);
			})
			.catch((error: unknown) => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonaError(errorText(error));
			})
			.finally(() => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonaLoading(false);
			});
	}, [storyId]);

	const selectStoryPersona = async (persona: PersonaDto | null) => {
		if (switchingPersonaId !== null) return;
		const nextPersonaText = persona === null ? null : persona.description;
		const currentTrimmed = storyPersona?.trim() ?? "";
		if (persona === null && currentTrimmed.length === 0) {
			setPersonaMenuOpen(false);
			setHeadMenu(false);
			return;
		}
		if (
			persona !== null &&
			currentTrimmed === persona.description.trim() &&
			(preferredPersonaId === null || preferredPersonaId === persona.id)
		) {
			setPersonaMenuOpen(false);
			setHeadMenu(false);
			return;
		}
		setSwitchingPersonaId(persona === null ? "__none__" : persona.id);
		try {
			const saved = await api.updateSettings(storyId, {
				persona: nextPersonaText,
			});
			setStoryPersona(saved.persona);
			setPreferredPersonaId(persona === null ? null : persona.id);
			setPersonaMenuOpen(false);
			setHeadMenu(false);
			onReloadStory();
			toast(
				persona === null
					? "已清空当前故事主角人设（下一楼生效）"
					: `主角人设已切换为「${persona.name}」（下一楼生效）`,
			);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSwitchingPersonaId(null);
		}
	};

	useEffect(() => {
		if (!headMenu) {
			setConfirmRemove(false);
			setExportGroupOpen(false);
			setMobileModelOpen(false);
			setPersonaMenuOpen(false);
		} else {
			loadPersonasForQuickSwitch();
		}
	}, [headMenu, loadPersonasForQuickSwitch]);

	useEffect(() => {
		if (!headMenu) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setHeadMenu(false);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target !== null && target.closest(".headmenu") === null) {
				setHeadMenu(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [headMenu]);

	const runExport = async (
		kind:
			| "book"
			| "txt"
			| "md-zip"
			| "epub"
			| "chat"
			| "pack"
			| "card-png"
			| "card-charx",
	) => {
		setHeadMenu(false);
		try {
			if (kind === "book") await exportStoryBookFile(storyId);
			else if (kind === "txt")
				await exportStoryTxtFile(storyId, { fallbackTitle: title });
			else if (kind === "md-zip")
				await exportStoryMdZipFile(storyId, { fallbackTitle: title });
			else if (kind === "epub")
				await exportStoryEpubFile(storyId, { fallbackTitle: title });
			else if (kind === "chat") await exportStoryChatFile(storyId);
			else if (kind === "card-png")
				await exportStoryCardFile(storyId, "png", { fallbackTitle: title });
			else if (kind === "card-charx")
				await exportStoryCardFile(storyId, "charx", { fallbackTitle: title });
			else await exportStoryPackFile(storyId, title);
			toast(
				kind === "book"
					? "已导出正文"
					: kind === "txt"
						? "已导出 TXT"
						: kind === "md-zip"
							? "已导出图文 ZIP"
							: kind === "epub"
								? "已导出 EPUB"
								: kind === "chat"
									? "已导出聊天记录"
									: kind === "card-png"
										? "已导出角色卡 PNG"
										: kind === "card-charx"
											? "已导出角色卡 .charx"
											: "已导出故事包",
			);
		} catch (error) {
			toast(errorText(error));
		}
	};

	const saveRename = async () => {
		const next = renameDraft.trim();
		if (next === "") {
			toast("标题不能为空");
			return;
		}
		setRenameBusy(true);
		try {
			await api.updateStory(storyId, { title: next });
			setRenaming(false);
			onReloadStory();
			toast("已重命名");
		} catch (error) {
			toast(errorText(error));
		} finally {
			setRenameBusy(false);
		}
	};

	const removeStory = async () => {
		try {
			await api.deleteStory(storyId);
			try {
				localStorage.removeItem("dramaticer.lastStory");
			} catch {
				// 隐私模式忽略。
			}
			toast("已移出书架");
			navigate("/");
		} catch (error) {
			toast(errorText(error));
		}
	};

	const modeLabel = MODE_LABELS[mode] ?? mode;
	const activeModelLabel = localModelLabel ?? writerModelLabel;
	const enabledModels = (channelsView?.models ?? []).filter(
		(model) => model.enabled,
	);
	const selectedBranch = branches.find((branch) => branch.id === headNodeId);
	const branchShowsFloor = branches.length > 1 && selectedBranch !== undefined;
	const activePersonaInfo = resolveActiveStoryPersona(
		storyPersona,
		personas ?? [],
		preferredPersonaId,
	);

	return (
		<>
			<header className="sheet-head">
				<div className="ttl">
					<Cover storyId={storyId} title={title} />
					<h1 title={title}>{title}</h1>
					<span className="head-status-wrap">
						<span className="head-status-pill">
							<TLink
								to="/settings"
								className="head-status-link head-model-trigger"
								aria-haspopup="menu"
								aria-expanded={modelMenuOpen}
								title="当前正文模型（点击切换写作模型）"
								onClick={(event) => {
									if (
										event.metaKey ||
										event.ctrlKey ||
										event.shiftKey ||
										event.altKey ||
										event.button !== 0
									) {
										return;
									}
									event.preventDefault();
									setHeadMenu(false);
									setModelMenuOpen((value) => !value);
								}}
							>
								{activeModelLabel || "未连模型"}
							</TLink>
							<span aria-hidden="true">·</span>
							<TLink
								to={`/stories/${encodeURIComponent(storyId)}/prefs`}
								className="head-status-link"
								title="当前写法（点击前往本故事设置）"
							>
								{modeLabel}
							</TLink>
						</span>
						{modelMenuOpen ? (
							<div
								className="model-quick-pop"
								role="menu"
								aria-label="切换正文写作模型"
							>
								<div className="model-quick-head">
									<strong>正文写作模型</strong>
									{switchingAlias !== null ? (
										<span className="muted">切换中…</span>
									) : null}
								</div>
								{modelsLoading && channelsView === null ? (
									<p className="muted model-quick-empty">正在读取模型列表…</p>
								) : modelsError !== null ? (
									<div className="model-quick-err" role="alert">
										<span className="muted">{modelsError}</span>
										<button
											type="button"
											className="btn ghost sm"
											onClick={loadChannelsForQuickSwitch}
										>
											重试
										</button>
									</div>
								) : enabledModels.length === 0 ? (
									<p className="muted model-quick-empty">
										还没有配置可用模型，请先前往模型设置。
									</p>
								) : (
									<div className="model-quick-list">
										{enabledModels.map((model) => {
											const isActive =
												channelsView?.roles.writer === model.alias;
											return (
												<button
													key={model.alias}
													type="button"
													role="menuitemradio"
													aria-checked={isActive}
													className={
														isActive
															? "model-quick-item active"
															: "model-quick-item"
													}
													disabled={switchingAlias !== null || busy}
													onClick={() => void selectWriterModel(model.alias)}
												>
													<span className="model-quick-id">{model.id}</span>
													<span className="model-quick-meta">
														{model.alias !== model.id ? (
															<span>{model.alias}</span>
														) : null}
														{isActive ? (
															<span aria-hidden="true">✓</span>
														) : null}
													</span>
												</button>
											);
										})}
									</div>
								)}
								<div className="model-quick-foot">
									<TLink
										role="menuitem"
										to="/settings"
										className="btn ghost sm"
										onClick={() => setModelMenuOpen(false)}
									>
										前往模型设置
									</TLink>
								</div>
							</div>
						) : null}
					</span>
					{branches.length > 1 ? (
						<select
							className="branchsel"
							aria-label="分支"
							value={selectedBranch?.id ?? ""}
							onChange={(event) => void onSwitchBranch(event.target.value)}
							disabled={busy}
						>
							{selectedBranch === undefined ? (
								<option value="">当前位置（中途）</option>
							) : null}
							{branches.map((branch) => (
								<option key={branch.id} value={branch.id}>
									{branch.label}
								</option>
							))}
						</select>
					) : null}
				</div>
				<div className="sheet-tools">
					{branchShowsFloor ? null : (
						<span className="label head-floor-count">第 {floorCount} 楼</span>
					)}
					{onToggleSearch !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-icon-btn"
							aria-label="查找楼层与书签"
							aria-pressed={searchOpen}
							title="查找楼层与书签（Ctrl+Shift+F）"
							onClick={onToggleSearch}
						>
							<svg
								viewBox="0 0 24 24"
								width="15"
								height="15"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.9"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<circle cx="11" cy="11" r="7" />
								<path d="m20 20-3.5-3.5" />
							</svg>
							{bookmarkCount > 0 ? (
								<span className="head-badge-dot" aria-hidden="true" />
							) : null}
						</button>
					) : null}
					{onToggleReadPrefs !== undefined ? (
						<span className="readprefs-wrap">
							<button
								type="button"
								className="btn ghost sm head-icon-btn readprefs-trigger"
								aria-label="阅读排版"
								aria-expanded={readPrefsOpen}
								title="阅读排版（字号 / 行距 / 栏宽 / 字体）"
								onClick={onToggleReadPrefs}
							>
								Aa
							</button>
							{readPrefsOpen ? (
								<Suspense fallback={null}>
									<ReadingPrefsPopover
										open={readPrefsOpen}
										onClose={onCloseReadPrefs ?? (() => {})}
									/>
								</Suspense>
							) : null}
						</span>
					) : null}
					<button
						type="button"
						className="btn ghost sm head-compact-hide"
						aria-label="打开分支树"
						title="查看故事分支与历史版本"
						onClick={onOpenTree}
					>
						分支树{branches.length > 1 ? ` · ${branches.length}` : ""}
					</button>
					{sandboxHost.enabled ? (
						sandboxHost.overlays.length > 0 ? (
							sandboxHost.overlays.map((overlay) => (
								<button
									key={overlay.id}
									type="button"
									className="btn ghost sm"
									aria-label={overlay.label}
									title={overlay.label}
									onClick={() => sandboxHost.openHost(overlay.id)}
								>
									{overlay.icon ? `${overlay.icon} ` : ""}
									{overlay.label}
									{overlay.badge !== undefined ? ` (${overlay.badge})` : ""}
								</button>
							))
						) : (
							<button
								type="button"
								className={
									sandboxHost.hasVisibleUi ? "btn gold sm" : "btn ghost sm"
								}
								title={
									sandboxHost.hasVisibleUi
										? "打开角色卡主界面"
										: "打开角色卡自定义面板"
								}
								onClick={() => sandboxHost.openHost()}
							>
								{sandboxHost.hasVisibleUi ? "原卡界面" : "原卡面板"}
							</button>
						)
					) : null}
					{visualStageEnabled && onToggleStageMode !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-compact-hide head-stage-btn"
							aria-pressed={stageModeOpen}
							title="切换视觉舞台模式"
							onClick={onToggleStageMode}
						>
							舞台模式
						</button>
					) : null}
					{onToggleDesktopDock !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-dock-toggle"
							aria-label={desktopDockCollapsed ? "展开右栏" : "收起右栏"}
							aria-pressed={!desktopDockCollapsed}
							title={desktopDockCollapsed ? "展开右栏" : "沉浸纯阅读"}
							onClick={onToggleDesktopDock}
						>
							{desktopDockCollapsed ? "边栏" : "沉浸"}
						</button>
					) : null}
					<button
						type="button"
						className="btn sm dockbtn"
						aria-expanded={dockOpen}
						aria-controls="dock"
						title="打开停靠栏"
						onClick={onOpenDock}
					>
						边栏
					</button>
					<div className="headmenu">
						<button
							type="button"
							className="btn ghost sm"
							aria-label="故事菜单"
							title="更多故事操作"
							aria-haspopup="menu"
							aria-expanded={headMenu}
							onClick={() => setHeadMenu((value) => !value)}
						>
							⋯
						</button>
						{headMenu ? (
							<div className="pushmenu" role="menu" aria-label="故事菜单">
								<div className="headmenu-sub headmenu-only-md">
									<button
										type="button"
										role="menuitem"
										className="headmenu-sub-trigger"
										aria-expanded={mobileModelOpen}
										onClick={() => {
											const next = !mobileModelOpen;
											setMobileModelOpen(next);
											if (next) loadChannelsForQuickSwitch();
										}}
									>
										<span>
											切换正文模型
											<small>{activeModelLabel || "未连模型"}</small>
										</span>
										<span aria-hidden="true">
											{mobileModelOpen ? "▾" : "▸"}
										</span>
									</button>
									{mobileModelOpen ? (
										<div className="headmenu-sublist">
											{modelsLoading && channelsView === null ? (
												<p className="muted model-quick-empty">
													正在读取模型列表…
												</p>
											) : modelsError !== null ? (
												<div className="model-quick-err" role="alert">
													<span className="muted">{modelsError}</span>
													<button
														type="button"
														className="btn ghost sm"
														onClick={loadChannelsForQuickSwitch}
													>
														重试
													</button>
												</div>
											) : enabledModels.length === 0 ? (
												<p className="muted model-quick-empty">
													还没有配置可用模型
												</p>
											) : (
												enabledModels.map((model) => {
													const isActive =
														channelsView?.roles.writer === model.alias;
													return (
														<button
															key={model.alias}
															type="button"
															role="menuitemradio"
															aria-checked={isActive}
															className="headmenu-sub-option"
															disabled={switchingAlias !== null || busy}
															onClick={() =>
																void selectWriterModel(model.alias)
															}
														>
															<span className="model-quick-id">{model.id}</span>
															{isActive ? (
																<span aria-hidden="true">✓</span>
															) : null}
														</button>
													);
												})
											)}
											<TLink
												role="menuitem"
												to="/settings"
												onClick={() => setHeadMenu(false)}
											>
												前往模型设置
											</TLink>
										</div>
									) : null}
								</div>
								<button
									type="button"
									role="menuitem"
									className="headmenu-only-sm"
									aria-label="打开分支树"
									onClick={() => {
										setHeadMenu(false);
										onOpenTree();
									}}
								>
									分支树{branches.length > 1 ? ` · ${branches.length}` : ""}
								</button>
								{visualStageEnabled && onToggleStageMode !== undefined ? (
									<button
										type="button"
										role="menuitem"
										className="headmenu-only-sm"
										aria-pressed={stageModeOpen}
										onClick={() => {
											setHeadMenu(false);
											onToggleStageMode();
										}}
									>
										{stageModeOpen ? "退出舞台模式" : "舞台模式"}
									</button>
								) : null}
								{onToggleSearch !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onToggleSearch();
										}}
									>
										搜索楼层 / 跳楼
									</button>
								) : null}
								{onOpenBookmarks !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onOpenBookmarks();
										}}
									>
										故事书签{bookmarkCount > 0 ? `（${bookmarkCount}）` : ""}
									</button>
								) : null}
								{onToggleReadPrefs !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onToggleReadPrefs();
										}}
									>
										阅读排版
									</button>
								) : null}
								<button
									type="button"
									role="menuitem"
									data-testid="play-menu-zen"
									onClick={() => {
										setHeadMenu(false);
										setZenMode((value) => !value);
									}}
								>
									{zenMode ? "退出沉浸阅读" : "沉浸阅读"}
								</button>
								<button
									type="button"
									role="menuitem"
									data-testid="play-menu-stats"
									onClick={() => {
										setHeadMenu(false);
										setStatsOpen(true);
									}}
								>
									故事统计
								</button>
								<button
									type="button"
									role="menuitem"
									data-testid="play-menu-shortcuts"
									onClick={() => {
										setHeadMenu(false);
										setShortcutsOpen(true);
									}}
								>
									快捷键速查
								</button>
								<div
									className="headmenu-sub"
									data-testid="play-persona-switcher"
								>
									<button
										type="button"
										role="menuitem"
										className="headmenu-sub-trigger"
										aria-expanded={personaMenuOpen}
										onClick={() => {
											const next = !personaMenuOpen;
											setPersonaMenuOpen(next);
											if (next && personas === null && !personaLoading) {
												loadPersonasForQuickSwitch();
											}
										}}
									>
										<span>
											切换主角人设
											<small>
												{storyPersona === undefined && personaLoading
													? "读取中…"
													: activePersonaInfo.label}
											</small>
										</span>
										<span aria-hidden="true">
											{personaMenuOpen ? "▾" : "▸"}
										</span>
									</button>
									{personaMenuOpen ? (
										<div className="headmenu-sublist">
											{personaLoading && personas === null ? (
												<p className="muted model-quick-empty">
													正在读取人设库…
												</p>
											) : personaError !== null ? (
												<div className="model-quick-err" role="alert">
													<span className="muted">{personaError}</span>
													<button
														type="button"
														className="btn ghost sm"
														onClick={loadPersonasForQuickSwitch}
													>
														重试
													</button>
												</div>
											) : (
												<>
													<button
														type="button"
														role="menuitemradio"
														aria-checked={
															!activePersonaInfo.isCustom &&
															activePersonaInfo.activePersonaId === null
														}
														className="headmenu-sub-option"
														disabled={switchingPersonaId !== null || busy}
														onClick={() => void selectStoryPersona(null)}
													>
														<span className="model-quick-id">不指定人设</span>
														{!activePersonaInfo.isCustom &&
														activePersonaInfo.activePersonaId === null ? (
															<span aria-hidden="true">✓</span>
														) : null}
													</button>
													{(personas ?? []).length === 0 ? (
														<p className="muted model-quick-empty">
															人设库为空，可前往全局设置新建或导入。
														</p>
													) : (
														(personas ?? []).map((persona) => {
															const isActive =
																activePersonaInfo.activePersonaId ===
																persona.id;
															return (
																<button
																	key={persona.id}
																	type="button"
																	role="menuitemradio"
																	aria-checked={isActive}
																	className="headmenu-sub-option"
																	disabled={switchingPersonaId !== null || busy}
																	onClick={() =>
																		void selectStoryPersona(persona)
																	}
																>
																	<span className="model-quick-id">
																		{persona.name}
																		{defaultPersonaId === persona.id
																			? "（默认）"
																			: ""}
																	</span>
																	{isActive ? (
																		<span aria-hidden="true">✓</span>
																	) : null}
																</button>
															);
														})
													)}
													<TLink
														role="menuitem"
														to="/settings?section=personas"
														onClick={() => setHeadMenu(false)}
													>
														管理人设库
													</TLink>
												</>
											)}
										</div>
									) : null}
								</div>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										setHeadMenu(false);
										setRenameDraft(title);
										setRenaming(true);
									}}
								>
									重命名
								</button>
								<div className="headmenu-sub">
									<button
										type="button"
										role="menuitem"
										className="headmenu-sub-trigger"
										aria-expanded={exportGroupOpen}
										onClick={() => setExportGroupOpen((value) => !value)}
									>
										<span>导出故事</span>
										<span aria-hidden="true">
											{exportGroupOpen ? "▾" : "▸"}
										</span>
									</button>
									{exportGroupOpen ? (
										<div className="headmenu-sublist">
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("book")}
											>
												导出正文
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("txt")}
											>
												导出 TXT
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("md-zip")}
											>
												导出图文 ZIP
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("epub")}
											>
												导出 EPUB
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("chat")}
											>
												导出聊天记录
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("pack")}
											>
												导出故事包
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("card-png")}
											>
												导出角色卡 PNG
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => void runExport("card-charx")}
											>
												导出角色卡 .charx
											</button>
										</div>
									) : null}
								</div>
								<TLink
									role="menuitem"
									to={`/stories/${encodeURIComponent(storyId)}/prefs`}
								>
									本故事设置
								</TLink>
								{confirmRemove ? (
									<div className="headmenu-confirm" aria-label="确认移出书架">
										<button
											type="button"
											role="menuitem"
											onClick={() => setConfirmRemove(false)}
										>
											取消
										</button>
										<button
											type="button"
											role="menuitem"
											className="danger"
											onClick={() => {
												setHeadMenu(false);
												void removeStory();
											}}
										>
											确认移出
										</button>
									</div>
								) : (
									<button
										type="button"
										role="menuitem"
										className="danger"
										onClick={() => setConfirmRemove(true)}
									>
										移出书架
									</button>
								)}
							</div>
						) : null}
					</div>
				</div>
			</header>
			{zenMode ? (
				<button
					type="button"
					className="btn ghost sm zen-exit-btn"
					data-testid="zen-exit-btn"
					aria-label="退出沉浸阅读"
					title="退出沉浸阅读（Esc）"
					onClick={() => setZenMode(false)}
				>
					退出沉浸
				</button>
			) : null}
			{renaming ? (
				<form
					className="rename-bar"
					onSubmit={(event) => {
						event.preventDefault();
						void saveRename();
					}}
				>
					<input
						// biome-ignore lint/a11y/noAutofocus: 展开重命名栏即聚焦输入框
						autoFocus
						className="v4in"
						aria-label="故事新标题"
						value={renameDraft}
						onChange={(event) => setRenameDraft(event.target.value)}
						onKeyDown={(event) => {
							if (isImeComposing(event)) return;
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								setRenaming(false);
							}
						}}
						disabled={renameBusy}
					/>
					<button
						type="submit"
						className="btn gold sm"
						disabled={renameBusy || renameDraft.trim() === ""}
					>
						{renameBusy ? "保存中…" : "保存"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setRenaming(false)}
						disabled={renameBusy}
					>
						取消
					</button>
				</form>
			) : null}
			{recap ? (
				<details className="recapbox" open>
					<summary>上回说到</summary>
					<p>{recap}</p>
				</details>
			) : null}
			<ShortcutsDialog
				open={shortcutsOpen}
				onClose={() => setShortcutsOpen(false)}
			/>
			<StoryStatsDialog
				open={statsOpen}
				storyId={storyId}
				storyTitle={title}
				fallbackFloorCount={floorCount}
				fallbackBranchCount={branches.length}
				onClose={() => setStatsOpen(false)}
			/>
		</>
	);
}
