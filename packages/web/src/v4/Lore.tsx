import type { ImportEntryKind, ImportMode } from "@dramaticer/core";
import {
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	type SandboxBridgeCapability,
	type SandboxDomainGroup,
	classifySandboxDomainHint,
} from "@dramaticer/core/sandbox";
import type {
	LoreBatchAction,
	LoreEditHistoryView,
	PlayerEdit,
	StoryLorePreviewView,
	StorySandboxView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { loreBatchApi } from "../api/lore-batch-api";
import { notifyStorySandboxRefresh } from "../sandbox/story-sandbox-context";
import { CodexConsole } from "./CodexConsole";
import { ImportInto } from "./ImportInto";
import { LoreSimulatePanel } from "./LoreSimulatePanel";
import { RegexTestPanel } from "./RegexTestPanel";
import { SandboxStoragePanel } from "./SandboxStoragePanel";
import {
	type ExportableLoreEntry,
	buildWorldbookJson,
	downloadTextFile,
	exportStoryLoreFile,
	sanitizeExportFileStem,
} from "./story-export";
import {
	Cover,
	Seg,
	Sw,
	TLink,
	errorText,
	formatTokens,
	sp,
	useAct,
	useLoad,
	useToast,
} from "./ui";

interface Entry {
	readonly id: string;
	readonly source: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly kind: ImportEntryKind;
	readonly tokens: number;
	readonly edited: boolean;
	readonly disabled: boolean;
	readonly locked: boolean;
	readonly memory: boolean;
}

interface LoreView {
	readonly cardName: string | null;
	readonly importMode: ImportMode;
	readonly entries: readonly Entry[];
	readonly kinds: readonly { kind: ImportEntryKind; count: number }[];
	readonly fixedTokens: { before: number; after: number };
}

type EditRecord = PlayerEdit;

const EDIT_SOURCE: Record<EditRecord["source"], string> = {
	player: "你改的",
	restore: "恢复原卡",
	ai: "卡升级",
	rejected: "被挡下的写入",
};

const BRIDGE_LABEL: Readonly<Record<string, string>> = {
	fillInput: "填入输入框",
	sendMessage: "代发消息",
	openImage: "查看图片",
	overlay: "原卡界面浮层",
	events: "楼层事件通知",
	storage: "本地数据存储",
	readState: "读取状态",
	writeState: "修改状态与数值",
	readFloors: "读取历史楼层",
	mutateFloors: "修改最新楼层",
	readLore: "读取世界书",
	writeLore: "修改世界书",
	backgroundGenerate: "后台生成内容",
};

const BRIDGE_IMPACT: Readonly<Record<string, string>> = {
	sendMessage: "允许卡片按钮替你向模型发送消息；未开启时点击按钮只填入或无效。",
	writeState:
		"允许卡片更新角色数值与状态栏；未开启时状态面板数值无法自动变动。",
	mutateFloors: "允许卡片改写最新一楼显示文本（原版本仍保留在候选列表中）。",
	writeLore: "允许卡片向本故事世界书写入或更新动态设定条目。",
	backgroundGenerate:
		"允许卡片在后台向模型发起额外文本生成请求（消耗后台额度）。",
};

const DOMAIN_GROUP_INFO: Readonly<
	Record<
		SandboxDomainGroup,
		{ readonly title: string; readonly desc: string; readonly warn?: string }
	>
> = {
	media: {
		title: "图片与媒体",
		desc: "仅允许加载图片、音视频与字体，禁止脚本与网络请求。",
	},
	cdn: {
		title: "脚本与样式",
		desc: "仅允许通过 HTTPS 加载界面脚本与样式库，禁止向该域名发网络请求。",
	},
	api: {
		title: "网络请求",
		desc: "允许卡片与该地址进行网络通信（支持 域名:端口）。",
		warn: "高风险：开启后卡片可向该外部地址发送数据；始终禁止本机与内网地址。",
	},
};

const KIND: Record<string, { label: string; color: string; when: string }> = {
	common: { label: "常识", color: "--ink", when: "每一轮都带" },
	entity: { label: "人物地点", color: "--teal", when: "在场或被提到时" },
	rule: { label: "规则", color: "--gold-ink", when: "涉及这条规则时" },
	state: { label: "数值", color: "--gold", when: "由程序记账，不占正文" },
	conditional: { label: "有条件", color: "--ok", when: "条件满足之后" },
	event: { label: "事件", color: "--bad", when: "交给导演，成为剧情线" },
	writing: { label: "文风", color: "--muted", when: "整体开关" },
	presentation: {
		label: "素材",
		color: "--line-strong",
		when: "显示用，不进正文",
	},
	options: { label: "选项", color: "--teal", when: "作者留下的选项" },
	"plugin-residue": { label: "旧总结", color: "--muted", when: "不使用" },
	unknown: { label: "未分类", color: "--line-strong", when: "按关键词命中时" },
};

/** 统计世界图谱实际条目总数（世界法则、角色花名册、关系、私密与误解、开放伏笔）。 */
export function countWorldCodexItems(
	codex:
		| Pick<WorldCodexView, "axioms" | "profiles" | "relations" | "threads">
		| null
		| undefined,
): number {
	if (codex === null || codex === undefined) return 0;
	const secretsCount = codex.profiles.reduce(
		(total, profile) => total + profile.secrets.length,
		0,
	);
	return (
		codex.axioms.length +
		codex.profiles.length +
		codex.relations.length +
		secretsCount +
		codex.threads.length
	);
}

/** 生成设定页副标题：旧世界书副本按条目数展示；无旧条目但启用世界图谱时统计世界图谱实际条数。 */
export function formatLoreSubtitle(input: {
	readonly entryCount: number;
	readonly editedCount: number;
	readonly showLoreCopy: boolean;
	readonly hasCodex: boolean;
	readonly codexCount: number;
	readonly codexLoading: boolean;
}): string {
	if (input.entryCount > 0) {
		const editedPart =
			input.editedCount > 0 ? `你改过 ${input.editedCount} 条。` : "";
		return `共 ${input.entryCount} 条，改的是这个故事自己的副本。${editedPart}`;
	}
	if (input.hasCodex) {
		return `世界图谱共 ${input.codexCount} 条，改的是这个故事自己的设定。`;
	}
	if (input.codexLoading && !input.showLoreCopy) {
		return "正在读取世界图谱…";
	}
	if (input.showLoreCopy) {
		return "共 0 条，改的是这个故事自己的副本。";
	}
	return "当前还没有设定条目，可导入角色卡或前往设置开启世界图谱。";
}

/** 判断设定页是否应展示「脚本与权限」分页（兼容纯正则角色卡、预设正则与沙箱脚本）。 */
export function shouldShowLoreSandboxTab(input: {
	readonly plugins:
		| readonly { readonly id: string; readonly enabled: boolean }[]
		| null
		| undefined;
	readonly sandbox: Pick<
		StorySandboxView,
		"renderers" | "detectedDomains" | "hasCardFrontend" | "regexRuleCount"
	> | null;
}): boolean {
	const sandboxPluginOn =
		input.plugins?.some(
			(plugin) => plugin.id === "compat.st-card-sandbox" && plugin.enabled,
		) ?? false;
	const presetPluginOn =
		input.plugins?.some(
			(plugin) => plugin.id === "compat.st-preset" && plugin.enabled,
		) ?? false;
	return (
		sandboxPluginOn ||
		presetPluginOn ||
		(input.sandbox !== null &&
			(input.sandbox.renderers.length > 0 ||
				input.sandbox.detectedDomains.length > 0 ||
				input.sandbox.hasCardFrontend === true ||
				(input.sandbox.regexRuleCount ?? 0) > 0))
	);
}

/** 切换单条世界书条目的选中态。 */
export function toggleLoreSelection(
	selected: ReadonlySet<string>,
	entryId: string,
): Set<string> {
	const next = new Set(selected);
	if (next.has(entryId)) next.delete(entryId);
	else next.add(entryId);
	return next;
}

/** 对当前筛选结果执行「全选当前筛选 / 取消全选」（保留其他筛选下的已选项）。 */
export function toggleSelectFilteredLore(
	selected: ReadonlySet<string>,
	filteredIds: readonly string[],
): Set<string> {
	const next = new Set(selected);
	if (filteredIds.length === 0) return next;
	const allSelected = filteredIds.every((id) => next.has(id));
	if (allSelected) {
		for (const id of filteredIds) next.delete(id);
	} else {
		for (const id of filteredIds) next.add(id);
	}
	return next;
}

/** 将已选中的世界书条目导出为标准兼容世界书 JSON（复用 story-export.ts 的 downloadTextFile）。 */
export function exportSelectedLoreEntries(
	title: string,
	entries: readonly ExportableLoreEntry[],
): string {
	const stem = sanitizeExportFileStem(title, "story");
	const fileName = `${stem}-lore-selected.json`;
	downloadTextFile(
		fileName,
		buildWorldbookJson(entries),
		"application/json;charset=utf-8",
	);
	return fileName;
}

/** 世界书紧凑批量操作条：未选时提供全选入口，选中 ≥ 1 条时浮现全部批量操作。 */
export function LoreBatchBar({
	shownCount,
	selectedCount,
	allShownSelected,
	busy,
	confirmDelete,
	onToggleSelectAllShown,
	onClearSelection,
	onRunAction,
	onExportSelected,
	onRequestDelete,
	onCancelDelete,
}: {
	readonly shownCount: number;
	readonly selectedCount: number;
	readonly allShownSelected: boolean;
	readonly busy: boolean;
	readonly confirmDelete: boolean;
	readonly onToggleSelectAllShown: () => void;
	readonly onClearSelection: () => void;
	readonly onRunAction: (action: LoreBatchAction) => void;
	readonly onExportSelected: () => void;
	readonly onRequestDelete: () => void;
	readonly onCancelDelete: () => void;
}) {
	if (shownCount === 0 && selectedCount === 0) return null;
	return (
		<section
			className="lore-batch-bar"
			data-testid="lore-batch-bar"
			aria-label="世界书批量操作"
			style={selectedCount > 0 ? { borderColor: "var(--cinnabar)" } : undefined}
		>
			<button
				type="button"
				className="btn ghost sm"
				disabled={busy || shownCount === 0}
				onClick={onToggleSelectAllShown}
			>
				{allShownSelected ? "取消全选" : "全选当前筛选"}
			</button>
			{selectedCount === 0 ? (
				<span className="muted" style={{ fontSize: 12.5 }}>
					当前筛选 {shownCount} 条，勾选条目后可批量管理
				</span>
			) : (
				<>
					<strong style={{ fontSize: 13 }}>已选 {selectedCount} 条</strong>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={onClearSelection}
					>
						清空选择
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={() => onRunAction("enable")}
					>
						批量启用
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={() => onRunAction("disable")}
					>
						批量停用
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={() => onRunAction("set_constant")}
					>
						设为常驻
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={() => onRunAction("unset_constant")}
					>
						取消常驻
					</button>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={onExportSelected}
					>
						导出所选
					</button>
					{confirmDelete ? (
						<span className="inline-confirm" aria-label="确认批量删除">
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy}
								onClick={onCancelDelete}
							>
								取消
							</button>
							<button
								type="button"
								className="btn sm danger-text"
								disabled={busy}
								onClick={() => onRunAction("delete")}
							>
								确认删除（{selectedCount}）
							</button>
						</span>
					) : (
						<button
							type="button"
							className="btn sm danger-text"
							disabled={busy}
							onClick={onRequestDelete}
						>
							批量删除
						</button>
					)}
				</>
			)}
		</section>
	);
}

/** 设定页：这个故事自己的设定副本，改它不影响卡库里的原卡。 */
export function Lore() {
	const { storyId = "" } = useParams();
	const act = useAct();
	const toast = useToast();
	const story = useLoad(() => api.getStory(storyId), [storyId]);
	const lore = useLoad<LoreView>(
		() => api.get(sp(storyId, "/lore-copy")),
		[storyId],
	);
	const sandbox = useLoad<StorySandboxView>(
		() => api.getStorySandbox(storyId),
		[storyId],
	);
	const codex = useLoad(() => api.getCodex(storyId), [storyId]);
	const plugins = useLoad(() => api.getStoryPlugins(storyId), [storyId]);
	const importAudit = useLoad(() => api.getImportAudit(storyId), [storyId]);
	const [filter, setFilter] = useState<string>("all");
	const [query, setQuery] = useState("");
	const [showAllEntries, setShowAllEntries] = useState(false);
	const [importing, setImporting] = useState(false);
	const [open, setOpen] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [preview, setPreview] = useState<{
		id: string;
		kind: string;
		condition: string;
		hit: boolean;
		reason: string;
	} | null>(null);
	const [history, setHistory] = useState<{
		id: string;
		edits: readonly EditRecord[];
	} | null>(null);
	const [search, setSearch] = useSearchParams();
	const [customDomain, setCustomDomain] = useState("");
	const [customGroup, setCustomGroup] = useState<SandboxDomainGroup>("media");
	const [confirmRestore, setConfirmRestore] = useState(false);
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [batchBusy, setBatchBusy] = useState(false);
	const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
	const [pendingSwitchEntry, setPendingSwitchEntry] = useState<
		Entry | "close" | null
	>(null);
	const [activePane, setActivePane] = useState<"entries" | "codex" | "sandbox">(
		() => {
			if (search.get("codex") !== null) return "codex";
			if (search.get("tab") === "sandbox") return "sandbox";
			return "entries";
		},
	);
	const entryParam = search.get("entry");
	const codexParam = search.get("codex");
	const tabParam = search.get("tab");
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零确认态与多选状态
	useEffect(() => {
		setConfirmRestore(false);
		setPendingSwitchEntry(null);
		setSelectedIds(new Set());
		setConfirmBatchDelete(false);
		setBatchBusy(false);
	}, [storyId]);
	useEffect(() => {
		if (codexParam !== null) {
			setActivePane("codex");
		} else if (tabParam === "sandbox") {
			setActivePane("sandbox");
		} else if (entryParam !== null || tabParam === "entries") {
			setActivePane("entries");
		}
	}, [codexParam, entryParam, tabParam]);
	// 从上下文跳过来时，打开这一条并翻到它。
	useEffect(() => {
		if (entryParam === null || lore.data === null) return;
		const entry = lore.data.entries.find((item) => item.id === entryParam);
		if (entry === undefined) return;
		setOpen(entry.id);
		setDraft(entry.content);
		document
			.getElementById(`entry-${entry.id}`)
			?.scrollIntoView({ block: "center" });
	}, [entryParam, lore.data]);

	if (lore.error !== null) {
		return (
			<section data-view="lore">
				<div className="v4err">
					<span>{lore.error}</span>
					<button type="button" className="btn ghost sm" onClick={lore.reload}>
						重试
					</button>
				</div>
			</section>
		);
	}
	if (lore.data === null) return <p className="v4empty">正在读取设定…</p>;
	const data = lore.data;
	const sandboxData = sandbox.data;
	const title = story.data?.title ?? "";
	const worldbookPluginOn =
		plugins.data?.plugins.some(
			(plugin) => plugin.id === "compat.st-worldbook" && plugin.enabled,
		) ?? false;
	const isPureNativeProfile =
		plugins.data?.profileId === "next-gen-native" ||
		plugins.data?.profileId === "minimalist-pure-write";
	const regexRuleCount = sandboxData?.regexRuleCount ?? 0;
	const showSandbox = shouldShowLoreSandboxTab({
		plugins: plugins.data?.plugins,
		sandbox: sandboxData,
	});
	const showLoreCopy = worldbookPluginOn || data.entries.length > 0;
	const hasCodex = codex.data?.worldCodexEnabled === true;
	const codexCount = countWorldCodexItems(codex.data);
	const codexLoading = codex.data === null && codex.error === null;
	const visibleTabsCount =
		(showLoreCopy ? 1 : 0) + (hasCodex ? 1 : 0) + (showSandbox ? 1 : 0);
	const effectivePane: "entries" | "codex" | "sandbox" =
		activePane === "codex" && hasCodex
			? "codex"
			: activePane === "sandbox" && showSandbox
				? "sandbox"
				: showLoreCopy
					? "entries"
					: hasCodex
						? "codex"
						: "sandbox";
	const showEntriesPane = showLoreCopy && effectivePane === "entries";
	const showCodexPane = hasCodex && effectivePane === "codex";
	const showSandboxPane = showSandbox && effectivePane === "sandbox";
	const showTokenSavings = data.fixedTokens.after < data.fixedTokens.before;
	const effectiveFilter =
		filter === "all" || data.kinds.some((item) => item.kind === filter)
			? filter
			: "all";
	const needle = query.trim().toLowerCase();
	const shown = data.entries.filter((entry) => {
		if (effectiveFilter !== "all" && entry.kind !== effectiveFilter) {
			return false;
		}
		if (needle.length === 0) return true;
		return (
			entry.name.toLowerCase().includes(needle) ||
			entry.content.toLowerCase().includes(needle) ||
			entry.keywords.some((kw) => kw.toLowerCase().includes(needle))
		);
	});
	const visibleEntries = showAllEntries ? shown : shown.slice(0, 300);
	const selectedEntries = data.entries.filter((entry) =>
		selectedIds.has(entry.id),
	);
	const selectedIdsList = selectedEntries.map((entry) => entry.id);
	const shownIds = shown.map((entry) => entry.id);
	const allShownSelected =
		shownIds.length > 0 && shownIds.every((id) => selectedIds.has(id));
	const openEntry =
		open === null
			? null
			: (data.entries.find((item) => item.id === open) ?? null);
	const applySwitchEntry = (target: Entry | "close") => {
		setPendingSwitchEntry(null);
		if (target === "close") {
			setOpen(null);
			setPreview(null);
			setHistory(null);
			return;
		}
		setOpen(target.id);
		setDraft(target.content);
		setPreview(null);
		setHistory(null);
	};
	const toggleEntry = (entry: Entry) => {
		if (
			openEntry !== null &&
			openEntry.id !== entry.id &&
			draft !== openEntry.content
		) {
			setPendingSwitchEntry(entry);
			return;
		}
		if (open === entry.id) {
			if (draft !== entry.content) {
				setPendingSwitchEntry("close");
				return;
			}
			applySwitchEntry("close");
			return;
		}
		applySwitchEntry(entry);
	};
	const options = data.entries.filter((entry) => entry.kind === "options");
	const edited = data.entries.filter(
		(entry) => entry.edited || entry.disabled,
	).length;

	const runBatchAction = (action: LoreBatchAction) => {
		if (batchBusy || selectedIdsList.length === 0) return;
		const targetIds = [...selectedIdsList];
		setBatchBusy(true);
		setConfirmBatchDelete(false);
		void loreBatchApi
			.batchEntries(storyId, { action, entryIds: targetIds })
			.then((result) => {
				if (action === "delete") {
					if (open !== null && targetIds.includes(open)) {
						applySwitchEntry("close");
					}
					setSelectedIds(new Set());
					void importAudit.reload();
				}
				void lore.reload();
				if (result.updatedCount === 0) {
					toast("所选条目已是目标状态，无需变更");
					return;
				}
				const labels: Record<LoreBatchAction, string> = {
					enable: `已启用 ${result.updatedCount} 条设定`,
					disable: `已停用 ${result.updatedCount} 条设定`,
					set_constant: `已将 ${result.updatedCount} 条设定设为常驻`,
					unset_constant: `已取消 ${result.updatedCount} 条设定的常驻状态`,
					delete: `已删除 ${result.updatedCount} 条设定`,
				};
				toast(labels[action]);
			})
			.catch((error: unknown) => {
				toast(errorText(error));
			})
			.finally(() => {
				setBatchBusy(false);
			});
	};

	const save = (entry: Entry, body: Record<string, unknown>, message: string) =>
		act(
			() =>
				api.call(
					"POST",
					sp(storyId, `/lore-copy/${encodeURIComponent(entry.id)}`),
					body,
				),
			() => {
				lore.reload();
				toast(message);
			},
		);

	const loadHistory = (entry: Entry) =>
		api
			.get<LoreEditHistoryView>(
				sp(
					storyId,
					`/memory/history?kind=lore&target=${encodeURIComponent(entry.id)}`,
				),
			)
			.then((result) => setHistory({ id: entry.id, edits: result.edits }))
			.catch((error: unknown) => {
				setHistory(null);
				toast(errorText(error));
			});

	const rollback = (entry: Entry, editId: number) =>
		act(
			() => api.call("POST", sp(storyId, "/memory/rollback"), { editId }),
			() => {
				lore.reload();
				void loadHistory(entry);
				toast("已回到那一版");
			},
		);

	const toggleDomain = (
		domain: string,
		allowed: boolean,
		group: SandboxDomainGroup = "media",
	) =>
		act(
			() => api.updateSandboxDomain(storyId, domain, allowed, group),
			() => {
				sandbox.reload();
				notifyStorySandboxRefresh(storyId);
				const groupLabel = DOMAIN_GROUP_INFO[group].title;
				toast(
					allowed
						? `已在「${groupLabel}」允许 ${domain}`
						: `已在「${groupLabel}」取消允许 ${domain}`,
				);
			},
		);

	const toggleCapability = (
		capability: SandboxBridgeCapability,
		granted: boolean,
	) =>
		act(
			() => api.updateSandboxCapability(storyId, capability, granted),
			() => {
				sandbox.reload();
				notifyStorySandboxRefresh(storyId);
				const label = BRIDGE_LABEL[capability] ?? capability;
				toast(granted ? `已授权 ${label}` : `已收回 ${label}`);
			},
		);

	const toggleDynamicEval = (allowed: boolean) =>
		act(
			() => api.updateSandboxDynamicEval(storyId, allowed),
			() => {
				sandbox.reload();
				notifyStorySandboxRefresh(storyId);
				toast(allowed ? "已为当前故事允许动态脚本" : "已关闭当前故事动态脚本");
			},
		);

	const addCustomDomain = () => {
		const trimmed = customDomain.trim();
		if (trimmed === "") return;
		toggleDomain(trimmed, true, customGroup);
		setCustomDomain("");
	};

	const toggleRenderer = (id: string, name: string, enabled: boolean) =>
		act(
			() => api.setFloorRendererEnabled(storyId, id, enabled),
			() => {
				sandbox.reload();
				notifyStorySandboxRefresh(storyId);
				toast(enabled ? `已开启 ${name}` : `已关闭 ${name}，正文按原文显示`);
			},
		);

	return (
		<section data-view="lore">
			<div className="vh">
				<div className="ttl" style={{ alignItems: "flex-start" }}>
					<Cover storyId={storyId} title={title} style={{ width: 64 }} />
					<div>
						<h1>设定 · {data.cardName ?? title}</h1>
						<p>
							{formatLoreSubtitle({
								entryCount: data.entries.length,
								editedCount: edited,
								showLoreCopy,
								hasCodex,
								codexCount,
								codexLoading,
							})}
						</p>
					</div>
				</div>
				<div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
					{showLoreCopy ? (
						<>
							<Seg<ImportMode>
								label="导入方式"
								value={data.importMode}
								options={[
									{ v: "upgrade", label: "优化" },
									{ v: "raw", label: "原样" },
								]}
								onChange={(value) =>
									act(
										() => api.updateSettings(storyId, { importMode: value }),
										() => {
											lore.reload();
											toast(value === "raw" ? "已切到原样" : "已切到优化");
										},
									)
								}
							/>
							{confirmRestore ? (
								<span className="inline-confirm" aria-label="确认恢复原卡">
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmRestore(false)}
									>
										取消
									</button>
									<button
										type="button"
										className="btn sm danger-text"
										onClick={() => {
											setConfirmRestore(false);
											void act(
												() =>
													api.call("POST", sp(storyId, "/lore-copy/restore")),
												() => {
													lore.reload();
													setOpen(null);
													setPendingSwitchEntry(null);
													toast(
														"已恢复成卡的原样（原有修改可在「修改历史」找回）",
													);
												},
											);
										}}
									>
										确认恢复
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn"
									onClick={() => setConfirmRestore(true)}
								>
									恢复原卡
								</button>
							)}
							<button
								type="button"
								className="btn"
								disabled={data.entries.length === 0}
								onClick={() => {
									exportStoryLoreFile(
										data.cardName ?? (title || storyId),
										data.entries,
									);
									toast(`已导出 ${data.entries.length} 条设定为世界书 JSON`);
								}}
							>
								导出设定
							</button>
						</>
					) : null}
					<button
						type="button"
						className="btn"
						aria-expanded={importing}
						onClick={() => setImporting((value) => !value)}
					>
						导入
					</button>
				</div>
			</div>
			{importing ? (
				<ImportInto
					storyId={storyId}
					onDone={() => {
						lore.reload();
						codex.reload();
						story.reload();
						sandbox.reload();
						plugins.reload();
						importAudit.reload();
					}}
				/>
			) : null}
			{(importAudit.data?.warnings?.length ?? 0) > 0 ? (
				<aside
					className="v4err"
					aria-label="导入提示"
					data-testid="import-audit-warnings"
					style={{ marginBottom: 12 }}
				>
					<strong>导入提示</strong>
					<ul>
						{(importAudit.data?.warnings ?? []).map((w) => (
							<li key={w.code}>
								<div>
									<b>{w.title}</b>：{w.message}
								</div>
								{w.itemNames && w.itemNames.length > 0 ? (
									<div className="muted">涉及项：{w.itemNames.join("、")}</div>
								) : null}
							</li>
						))}
					</ul>
				</aside>
			) : null}
			{visibleTabsCount > 1 ? (
				<div
					className="subtabs lore-pane-tabs"
					role="tablist"
					aria-label="设定视图"
				>
					{showLoreCopy ? (
						<button
							type="button"
							role="tab"
							aria-selected={effectivePane === "entries"}
							onClick={() => {
								setActivePane("entries");
								if (
									search.get("codex") !== null ||
									search.get("tab") !== null
								) {
									const next = new URLSearchParams(search);
									next.delete("codex");
									next.delete("focus");
									next.delete("tab");
									setSearch(next, { replace: true });
								}
							}}
						>
							设定条目（{data.entries.length}）
						</button>
					) : null}
					{hasCodex ? (
						<button
							type="button"
							role="tab"
							aria-selected={effectivePane === "codex"}
							onClick={() => {
								setActivePane("codex");
								if (search.get("tab") !== null) {
									const next = new URLSearchParams(search);
									next.delete("tab");
									setSearch(next, { replace: true });
								}
							}}
						>
							世界图谱
						</button>
					) : null}
					{showSandbox ? (
						<button
							type="button"
							role="tab"
							aria-selected={effectivePane === "sandbox"}
							onClick={() => {
								setActivePane("sandbox");
								const next = new URLSearchParams(search);
								next.delete("codex");
								next.delete("focus");
								next.set("tab", "sandbox");
								setSearch(next, { replace: true });
							}}
						>
							脚本与权限
						</button>
					) : null}
				</div>
			) : null}
			{showCodexPane && codex.data !== null ? (
				<CodexConsole
					storyId={storyId}
					codex={codex.data}
					initialSection={search.get("codex")}
					focusId={search.get("focus")}
					onReload={codex.reload}
					onLoreChanged={() => {
						lore.reload();
						plugins.reload();
					}}
				/>
			) : null}
			{!showLoreCopy && !showSandbox && !hasCodex ? (
				<div className="welcome-card" style={{ marginTop: 12 }}>
					<h2>这个故事还没有设定内容</h2>
					<p className="muted">
						可以导入角色卡、世界书或预设，或前往故事设置开启「世界图谱」手动搭建人物与法则。
					</p>
					<div className="welcome-actions">
						<button
							type="button"
							className="btn gold sm"
							onClick={() => setImporting(true)}
						>
							导入角色卡或世界书
						</button>
						<TLink
							className="btn sm"
							to={`/stories/${encodeURIComponent(storyId)}/prefs?tab=feat`}
						>
							前往功能开关
						</TLink>
					</div>
				</div>
			) : null}
			{showEntriesPane ? (
				<div className="audit">
					<div>
						<div
							className="bar"
							role="img"
							aria-label={`${data.entries.length} 条的类型分布`}
						>
							{data.kinds.map((item) => (
								<i
									key={item.kind}
									style={{
										flex: item.count,
										background: `var(${KIND[item.kind]?.color ?? "--soft"})`,
									}}
									title={`${KIND[item.kind]?.label ?? item.kind} ${item.count}`}
								/>
							))}
						</div>
						<div className="audit-legend" aria-label="类型图例">
							{data.kinds.map((item) => (
								<span key={item.kind} className="legenditem">
									<i
										style={{
											background: `var(${KIND[item.kind]?.color ?? "--soft"})`,
										}}
									/>
									<span>{KIND[item.kind]?.label ?? item.kind}</span>
									<span className="num">{item.count}</span>
								</span>
							))}
						</div>
					</div>
					<div className="cost">
						<span className="label">每轮固定带入</span>
						{showTokenSavings ? (
							<>
								<del className="big was num">
									{formatTokens(data.fixedTokens.before)}
								</del>
								<span className="arrow" aria-hidden="true">
									→
								</span>
								<span className="big num">
									{formatTokens(data.fixedTokens.after)}
								</span>
								<small className="muted cost-saved">
									节省{" "}
									{formatTokens(
										data.fixedTokens.before - data.fixedTokens.after,
									)}{" "}
									字
								</small>
							</>
						) : (
							<span className="big num">
								{formatTokens(data.fixedTokens.after)}
							</span>
						)}
					</div>
				</div>
			) : null}
			{showSandboxPane ? (
				<section className="sandbox-perms" aria-label="卡片脚本与联网">
					{isPureNativeProfile ? (
						<p className="muted" data-testid="lore-compat-zone-hint">
							兼容与扩展区：此页管理 ST 兼容脚本、正则与沙箱联网权限。
						</p>
					) : null}
					<h2>卡片脚本与联网</h2>
					<p>
						卡里的脚本要用某个域名时，先在这里允许。允许名单只属于这个故事。
					</p>
					{sandbox.error !== null ? (
						<p className="v4err">{sandbox.error}</p>
					) : sandboxData === null ? (
						<p className="muted">正在读取…</p>
					) : (
						<>
							<div className="sandbox-block">
								<h3>楼层渲染器</h3>
								{sandboxData.renderers.length === 0 ? (
									<p className="muted">
										{sandboxData.sandboxEnabled === false &&
										(regexRuleCount > 0 || sandboxData.hasCardFrontend)
											? `检测到原卡前端资源（含 ${regexRuleCount} 条正则规则），当前尚未启用「原卡前端」沙箱；启用后将在此列出楼层与宿主渲染器。`
											: "这张卡没有声明楼层渲染插件。"}
									</p>
								) : (
									<ul>
										{sandboxData.renderers.map((renderer) => (
											<li key={renderer.id}>
												<div className="sandbox-renderer-info">
													<b>{renderer.name}</b>
													<span className="muted">
														{" · "}
														{renderer.permissions.length === 0
															? "只显示，不调用界面"
															: renderer.permissions
																	.map((item) => BRIDGE_LABEL[item] ?? item)
																	.join("、")}
													</span>
												</div>
												<Sw
													checked={renderer.enabled}
													label={`启用 ${renderer.name}`}
													onChange={(value) =>
														toggleRenderer(renderer.id, renderer.name, value)
													}
												/>
											</li>
										))}
									</ul>
								)}
							</div>
							<RegexTestPanel storyId={storyId} ruleCount={regexRuleCount} />
							<div className="sandbox-block">
								<h3>高权限能力（默认关闭）</h3>
								<p className="muted">
									涉及代发消息、修改状态、改写最新楼层、修改世界书或后台生成的权限默认关闭，需要由你逐项授予当前故事。
								</p>
								<ul className="domainlist">
									{HIGH_PRIVILEGE_SANDBOX_CAPABILITIES.map((cap) => (
										<li key={cap} className="sandbox-cap-row">
											<div className="sandbox-cap-info">
												<span>{BRIDGE_LABEL[cap] ?? cap}</span>
												{BRIDGE_IMPACT[cap] ? (
													<small className="muted">{BRIDGE_IMPACT[cap]}</small>
												) : null}
											</div>
											<Sw
												checked={sandboxData.grantedCapabilities.includes(cap)}
												label={`授予 ${BRIDGE_LABEL[cap] ?? cap}`}
												onChange={(value) => toggleCapability(cap, value)}
											/>
										</li>
									))}
									<li className="sandbox-cap-row">
										<div className="sandbox-cap-info">
											<span>允许动态脚本（高风险）</span>
											<small className="muted">
												仅对当前故事沙箱开放动态求值（new Function /
												eval），仍保持跨源隔离、不暴露 Cookie 与密钥。
											</small>
										</div>
										<Sw
											checked={sandboxData.allowDynamicEval === true}
											label="允许动态脚本（高风险）"
											onChange={(value) => toggleDynamicEval(value)}
										/>
									</li>
								</ul>
							</div>
							<div className="sandbox-block">
								<h3>外部域名权限</h3>
								<p className="muted">
									按资源类型分别放行；本机地址与内网 IP 始终禁止。
								</p>
								<form
									className="sandbox-domain-add"
									onSubmit={(event) => {
										event.preventDefault();
										addCustomDomain();
									}}
								>
									<input
										type="text"
										aria-label="外部域名"
										placeholder="输入域名或 域名:端口（如 example.com）"
										value={customDomain}
										onChange={(event) => setCustomDomain(event.target.value)}
									/>
									<select
										aria-label="域名用途分组"
										value={customGroup}
										onChange={(event) =>
											setCustomGroup(event.target.value as SandboxDomainGroup)
										}
									>
										<option value="media">图片与媒体</option>
										<option value="cdn">脚本与样式</option>
										<option value="api">网络请求</option>
									</select>
									<button
										type="submit"
										className="btn sm"
										disabled={customDomain.trim() === ""}
									>
										添加放行
									</button>
								</form>
								{(["media", "cdn", "api"] as const).map((group) => {
									const info = DOMAIN_GROUP_INFO[group];
									const allowedForGroup =
										sandboxData.allowedDomainGroups[group];
									const detectedForGroup = sandboxData.detectedDomains.filter(
										(domain) =>
											classifySandboxDomainHint(domain) === group ||
											allowedForGroup.includes(domain),
									);
									const groupDomains = Array.from(
										new Set([...allowedForGroup, ...detectedForGroup]),
									);
									return (
										<div key={group} className="sandbox-group">
											<h4>
												{info.title}
												{group === "api" ? (
													<span className="pill mute">高风险</span>
												) : null}
											</h4>
											<p className="muted">{info.desc}</p>
											{info.warn ? (
												<p className="sandbox-warn">{info.warn}</p>
											) : null}
											{groupDomains.length === 0 ? (
												<p className="muted">该分组暂无记录。</p>
											) : (
												<ul className="domainlist">
													{groupDomains.map((domain) => (
														<li key={`${group}:${domain}`}>
															<span>{domain}</span>
															<Sw
																checked={allowedForGroup.includes(domain)}
																label={`在「${info.title}」允许 ${domain}`}
																onChange={(value) =>
																	toggleDomain(domain, value, group)
																}
															/>
														</li>
													))}
												</ul>
											)}
										</div>
									);
								})}
							</div>
							<SandboxStoragePanel storyId={storyId} />
						</>
					)}
				</section>
			) : null}
			{showEntriesPane ? (
				<>
					<LoreSimulatePanel
						storyId={storyId}
						onLocateEntry={(entryId) => {
							const target = data.entries.find((item) => item.id === entryId);
							if (target === undefined) return;
							setFilter("all");
							setQuery("");
							setShowAllEntries(true);
							if (
								openEntry !== null &&
								openEntry.id !== target.id &&
								draft !== openEntry.content
							) {
								setPendingSwitchEntry(target);
							} else {
								applySwitchEntry(target);
							}
							requestAnimationFrame(() => {
								document
									.getElementById(`entry-${target.id}`)
									?.scrollIntoView({ block: "center" });
							});
						}}
					/>
					<div className="filters">
						{data.entries.length > 0 ? (
							<input
								className="v4in"
								type="search"
								aria-label="筛选设定条目"
								placeholder="搜索标题、关键词或正文…"
								style={{ flex: "1 1 200px", maxWidth: 320 }}
								value={query}
								onChange={(event) => {
									setQuery(event.target.value);
									setShowAllEntries(false);
								}}
							/>
						) : null}
						<button
							type="button"
							className="chip"
							aria-pressed={effectiveFilter === "all"}
							onClick={() => setFilter("all")}
						>
							全部
						</button>
						{data.kinds.map((item) => (
							<button
								type="button"
								className="chip"
								key={item.kind}
								aria-pressed={effectiveFilter === item.kind}
								onClick={() => setFilter(item.kind)}
							>
								{KIND[item.kind]?.label ?? item.kind} {item.count}
							</button>
						))}
					</div>
					<LoreBatchBar
						shownCount={shown.length}
						selectedCount={selectedEntries.length}
						allShownSelected={allShownSelected}
						busy={batchBusy}
						confirmDelete={confirmBatchDelete}
						onToggleSelectAllShown={() => {
							setConfirmBatchDelete(false);
							setSelectedIds((prev) =>
								toggleSelectFilteredLore(prev, shownIds),
							);
						}}
						onClearSelection={() => {
							setConfirmBatchDelete(false);
							setSelectedIds(new Set());
						}}
						onRunAction={runBatchAction}
						onExportSelected={() => {
							if (selectedEntries.length === 0) return;
							exportSelectedLoreEntries(
								data.cardName ?? (title || storyId),
								selectedEntries,
							);
							toast(`已导出所选 ${selectedEntries.length} 条设定为世界书 JSON`);
						}}
						onRequestDelete={() => setConfirmBatchDelete(true)}
						onCancelDelete={() => setConfirmBatchDelete(false)}
					/>
					<div id="entries">
						{shown.length === 0 ? (
							<p style={{ color: "var(--muted)", padding: "14px 0" }}>
								{data.entries.length === 0
									? "这个故事还没有设定。导入一张卡或世界书。"
									: needle.length > 0
										? `没有包含「${query.trim()}」的条目。`
										: "这一类里没有条目。"}
							</p>
						) : null}
						{visibleEntries.map((entry) => (
							<div
								className="entry"
								key={entry.id}
								id={`entry-${entry.id}`}
								data-selected={selectedIds.has(entry.id) ? "true" : undefined}
							>
								{/* biome-ignore lint/a11y/useKeyWithClickEvents: 展开入口，旁边的编辑按钮与控件支持完整键盘操作 */}
								<div
									className="head"
									onClick={(event) => {
										if (
											(event.target as HTMLElement).closest(
												".sw, button, input, label",
											) !== null
										) {
											return;
										}
										toggleEntry(entry);
									}}
								>
									<div className="lore-entry-main">
										<input
											type="checkbox"
											aria-label={`选择 ${entry.name}`}
											checked={selectedIds.has(entry.id)}
											style={{
												flex: "none",
												width: 16,
												height: 16,
												accentColor: "var(--cinnabar)",
												cursor: "pointer",
											}}
											onClick={(event) => event.stopPropagation()}
											onChange={() => {
												setConfirmBatchDelete(false);
												setSelectedIds((prev) =>
													toggleLoreSelection(prev, entry.id),
												);
											}}
										/>
										<div style={{ minWidth: 0 }}>
											<h3>
												{entry.name}{" "}
												<span className="pill mute">
													{KIND[entry.kind]?.label ?? entry.kind}
												</span>{" "}
												{entry.edited ? (
													<span className="pill gold">你改的</span>
												) : null}
												{entry.memory ? (
													<span className="pill mute">初始记忆</span>
												) : null}
											</h3>
											<div className="when">
												什么时候带上：
												{entry.constant
													? "每一轮都带"
													: entry.keywords.length > 0
														? `提到「${entry.keywords.slice(0, 4).join("、")}」时`
														: (KIND[entry.kind]?.when ?? "命中时")}
											</div>
										</div>
									</div>
									<button
										type="button"
										className="btn ghost sm"
										aria-expanded={open === entry.id}
										aria-label={open === entry.id ? "收起详情" : "展开编辑"}
										onClick={(event) => {
											event.stopPropagation();
											toggleEntry(entry);
										}}
									>
										{open === entry.id ? "收起" : "编辑"}
									</button>
									<Sw
										checked={!entry.disabled}
										label={`启用 ${entry.name}`}
										onChange={(enabled) =>
											save(
												entry,
												{ disabled: !enabled },
												enabled ? "已启用" : "已停用，只影响这个故事",
											)
										}
									/>
								</div>
								{open === entry.id ? (
									<div className="edit">
										{pendingSwitchEntry !== null ? (
											<div className="inline-warn-bar" role="alert">
												<span>当前条目的修改尚未保存，确定放弃吗？</span>
												<span className="inline-confirm">
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => setPendingSwitchEntry(null)}
													>
														继续编辑
													</button>
													<button
														type="button"
														className="btn sm danger-text"
														onClick={() => applySwitchEntry(pendingSwitchEntry)}
													>
														放弃修改
													</button>
												</span>
											</div>
										) : null}
										<textarea
											value={draft}
											onChange={(event) => setDraft(event.target.value)}
										/>
										<div className="row">
											<span className="label">类型</span>
											<select
												value={entry.kind}
												onChange={(event) =>
													act(
														() =>
															api.updateImportAuditEntry(
																storyId,
																entry.source,
																{
																	kind: event.target.value as ImportEntryKind,
																},
															),
														() => {
															lore.reload();
															toast("类型已改，下一轮生效");
														},
													)
												}
											>
												{Object.entries(KIND).map(([kind, info]) => (
													<option key={kind} value={kind}>
														{info.label}
													</option>
												))}
											</select>
											<label style={{ fontSize: 13 }}>
												<input
													type="checkbox"
													checked={entry.constant}
													onChange={(event) =>
														save(
															entry,
															{ constant: event.target.checked },
															"生效条件已改",
														)
													}
												/>{" "}
												每一轮都带
											</label>
											<input
												className="v4in"
												style={{ width: 220 }}
												defaultValue={entry.keywords.join("、")}
												placeholder="关键词，用顿号隔开"
												onBlur={(event) => {
													const keywords = event.target.value
														.split(/[、,，]/)
														.map((word) => word.trim())
														.filter((word) => word !== "");
													if (
														keywords.join("、") !== entry.keywords.join("、")
													) {
														void save(entry, { keywords }, "生效条件已改");
													}
												}}
											/>
											<button
												type="button"
												className="btn sm gold"
												onClick={() =>
													save(
														entry,
														{ content: draft },
														"已保存，下一轮生效。只改了这个故事的副本",
													)
												}
											>
												保存
											</button>
											<button
												type="button"
												className="btn sm"
												onClick={() =>
													api
														.get<StoryLorePreviewView>(
															sp(
																storyId,
																`/lore-copy/${encodeURIComponent(entry.id)}/preview`,
															),
														)
														.then((result) =>
															setPreview({
																id: entry.id,
																kind: result.kind,
																condition: result.condition,
																hit: result.hit,
																reason: result.reason,
															}),
														)
														.catch((error: unknown) => toast(errorText(error)))
												}
											>
												现在会带上吗
											</button>
											<button
												type="button"
												className="btn sm"
												onClick={() =>
													history?.id === entry.id
														? setHistory(null)
														: void loadHistory(entry)
												}
											>
												修改历史
											</button>
											{entry.kind === "plugin-residue" ? (
												<button
													type="button"
													className="btn sm"
													aria-pressed={entry.memory}
													onClick={() =>
														act(
															() =>
																api.updateImportAuditEntryMemory(
																	storyId,
																	entry.source,
																	{ memory: !entry.memory },
																),
															() => {
																lore.reload();
																toast(
																	entry.memory ? "已撤销" : "已转为初始记忆",
																);
															},
														)
													}
												>
													{entry.memory ? "撤销转换" : "转为初始记忆"}
												</button>
											) : null}
											{entry.edited || entry.disabled ? (
												<button
													type="button"
													className="btn sm"
													onClick={() =>
														save(
															entry,
															{ restore: true },
															"这一条已恢复成原卡的样子",
														)
													}
												>
													恢复这一条
												</button>
											) : null}
										</div>
										{preview?.id === entry.id ? (
											<div className="when">
												类型：{KIND[preview.kind]?.label ?? preview.kind} ·
												条件：
												{preview.condition} ·{" "}
												{preview.hit ? "这一轮会带上" : "这一轮不会带上"}：
												{preview.reason}
											</div>
										) : null}
										{history?.id === entry.id ? (
											<div className="when">
												{history.edits.length === 0
													? "还没有修改记录。"
													: history.edits.map((edit, index) => (
															<div key={edit.id}>
																<span>
																	#{edit.id} {EDIT_SOURCE[edit.source]}
																</span>{" "}
																<span>
																	{edit.disabled
																		? "已停用"
																		: edit.value !== null &&
																				typeof edit.value === "object" &&
																				!Array.isArray(edit.value) &&
																				typeof edit.value.content === "string"
																			? edit.value.content
																			: "恢复原卡"}
																</span>{" "}
																{index < history.edits.length - 1 ? (
																	<button
																		type="button"
																		className="btn sm"
																		onClick={() => rollback(entry, edit.id)}
																	>
																		回到这一版
																	</button>
																) : null}
															</div>
														))}
											</div>
										) : null}
									</div>
								) : null}
							</div>
						))}
						{!showAllEntries && shown.length > 300 ? (
							<div
								className="stat"
								style={{
									padding: "12px 0",
									display: "flex",
									alignItems: "center",
									gap: 10,
								}}
							>
								<span className="muted">
									当前显示前 300 条（共 {shown.length}{" "}
									条），可使用上方搜索筛选。
								</span>
								<button
									type="button"
									className="btn sm"
									onClick={() => setShowAllEntries(true)}
								>
									显示全部
								</button>
							</div>
						) : null}
					</div>
					{options.length > 0 ? (
						<>
							<div className="label" style={{ marginTop: 22 }}>
								作者留下的选项
							</div>
							<div className="rows">
								{options.map((entry) => (
									<div key={entry.id}>
										<span>{entry.name}</span>
										<span>
											<Sw
												checked={!entry.disabled}
												label={entry.name}
												onChange={(enabled) =>
													save(
														entry,
														{ disabled: !enabled },
														enabled ? "已打开" : "已关掉",
													)
												}
											/>
										</span>
									</div>
								))}
							</div>
						</>
					) : null}
				</>
			) : null}
		</section>
	);
}
