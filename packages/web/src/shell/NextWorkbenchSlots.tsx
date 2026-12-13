import type {
	QuickReplySetDto,
	StoryLoreView,
	StorySettings,
	WritingMode,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { Suspense, lazy, memo, useEffect, useState } from "react";
import { api } from "../api";
import { loreBatchApi } from "../api/lore-batch-api";
import {
	RUNTIME_COMPUTE_PROFILE_OPTIONS,
	type RuntimeComputeProfile,
	loadRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../lib/compute-profile";
import { resolvePlayModuleEnabled } from "../lib/on-demand-modules";
import { exportStoryTemplateFile } from "../lib/story-export";
import { useToast } from "../lib/toast";
import { NextPromptInspector } from "./NextPromptInspector";
export {
	NextWorkbenchDiagnosticsSlot,
	type NextWorkbenchDiagnosticsSlotProps,
} from "./NextWorkbenchDiagnosticsSlot";
export {
	NextWorkbenchLedgerSlot,
	type NextWorkbenchLedgerSlotProps,
} from "./NextWorkbenchLedgerSlot";
import { NEXT_TESTIDS } from "./testids";

const LazyVisualStageWorkbench = lazy(() =>
	import("../features/visual-stage/VisualStageWorkbench").then((m) => ({
		default: m.VisualStageWorkbench,
	})),
);
const LazyLivingWorldPanel = lazy(() =>
	import("../features/living-world/LivingWorldPanel").then((m) => ({
		default: m.LivingWorldPanel,
	})),
);
const ROW_SP = { justifyContent: "space-between", gap: "8px" } as const;
const CARD_ROW = {
	justifyContent: "space-between",
	padding: "8px 10px",
} as const;
const FLEX1 = { flex: 1 } as const;

/** W3-M2 按需视觉舞台与多角色配音工作台槽位（关闭时零懒加载分包、零接口请求）。 */
export function NextWorkbenchVisualStageSlot(props: {
	readonly storyId: string;
	readonly settings: StorySettings | null;
	readonly capabilities?: readonly string[];
	readonly serverVisualStageEnabled?: boolean;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
}) {
	const { storyId, settings, capabilities, onSettingsUpdated } = props;
	const toast = useToast();
	const [expanded, setExpanded] = useState(false);
	const [synced, setSynced] = useState(props.serverVisualStageEnabled ?? true);
	const [syncing, setSyncing] = useState(false);
	useEffect(() => {
		if (props.serverVisualStageEnabled) setSynced(true);
	}, [props.serverVisualStageEnabled]);
	if (
		!storyId ||
		!resolvePlayModuleEnabled("native.visual-stage", {
			capabilities,
			settings,
			storyId,
		})
	) {
		return null;
	}
	const toggle = async () => {
		if (expanded) return setExpanded(false);
		if (!synced) {
			setSyncing(true);
			try {
				await api.updateStoryPlugins(storyId, {
					switches: { "native.visual-stage": true },
				});
				setSynced(true);
			} catch (err) {
				toast(err instanceof Error ? err.message : "同步视觉舞台开关失败");
			} finally {
				setSyncing(false);
			}
		}
		setExpanded(true);
	};
	return (
		<div className="next-stack">
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<strong>视觉舞台与多角色配音</strong>
				<button
					type="button"
					className={expanded ? "next-btn next-btn-primary" : "next-btn"}
					disabled={syncing}
					data-testid={NEXT_TESTIDS.workbenchVisualStageToggleBtn}
					onClick={() => void toggle()}
				>
					{expanded ? "收起视觉工坊" : "打开视觉工坊"}
				</button>
			</div>
			{expanded ? (
				<Suspense fallback={<p className="next-muted">加载视觉工坊…</p>}>
					<LazyVisualStageWorkbench
						storyId={storyId}
						settings={settings}
						onSettingsUpdated={onSettingsUpdated}
						onClose={() => setExpanded(false)}
					/>
				</Suspense>
			) : null}
		</div>
	);
}

/** W3-M3 按需活体世界幕后提案与多卡群聊槽位（关闭时零懒加载分包、零接口请求）。 */
export function NextWorkbenchLivingWorldSlot(props: {
	readonly storyId: string;
	readonly settings: StorySettings | null;
	readonly capabilities?: readonly string[];
}) {
	const [expanded, setExpanded] = useState(false);
	if (!props.storyId || !resolvePlayModuleEnabled("native.living-world", props))
		return null;
	return (
		<div className="next-stack">
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<strong>活体世界与多卡群聊</strong>
				<button
					type="button"
					className={expanded ? "next-btn next-btn-primary" : "next-btn"}
					data-testid={NEXT_TESTIDS.workbenchLivingWorldToggleBtn}
					onClick={() => setExpanded((v) => !v)}
				>
					{expanded ? "收起幕后与群聊" : "打开幕后与群聊"}
				</button>
			</div>
			{expanded ? (
				<Suspense fallback={<p className="next-muted">加载活体世界面板…</p>}>
					<LazyLivingWorldPanel
						storyId={props.storyId}
						onClose={() => setExpanded(false)}
					/>
				</Suspense>
			) : null}
		</div>
	);
}

/** W1-M3 / Stage 2 检视器 `CompiledTurnIR` Prompt 与一键记忆手术刀槽位。 */
export function NextWorkbenchInspectorSlot(props: {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly onRerolled?: (newNodeId: string) => void;
}) {
	if (!props.storyId) return null;
	return (
		<NextPromptInspector
			storyId={props.storyId}
			nodeId={props.headNodeId}
			onRerolled={props.onRerolled}
		/>
	);
}

/** W2-M1 工作台「时空」签快捷入口：呼出交互式时空树、支线对比与节点重新提取。 */
export function NextWorkbenchTimelineActions(props: {
	readonly headNodeId: string | null;
	readonly nodeCount: number;
	readonly onOpenDag?: (
		nodeId?: string | null,
		mode?: "inspect" | "compare" | "replay",
	) => void;
}) {
	if (!props.onOpenDag) return null;
	const { headNodeId, nodeCount, onOpenDag } = props;
	return (
		<div className="next-row">
			<button
				type="button"
				className="next-btn next-btn-primary"
				data-testid={NEXT_TESTIDS.workbenchTimelineOpenDagBtn}
				onClick={() => onOpenDag(headNodeId, "inspect")}
			>
				打开时空树
			</button>
			<button
				type="button"
				className="next-btn"
				disabled={nodeCount < 2}
				data-testid={NEXT_TESTIDS.workbenchTimelineCompareBtn}
				onClick={() => onOpenDag(headNodeId, "compare")}
			>
				对比支线
			</button>
			<button
				type="button"
				className="next-btn"
				disabled={!headNodeId}
				data-testid={NEXT_TESTIDS.workbenchTimelineReplayBtn}
				onClick={() => onOpenDag(headNodeId, "replay")}
			>
				从此楼重新提取
			</button>
		</div>
	);
}

export interface NextWorkbenchLoreTabProps {
	readonly storyId: string;
	readonly storyTitle?: string;
	readonly settings: StorySettings | null;
	readonly lore: StoryLoreView | null;
	readonly serverVisualStageEnabled?: boolean;
	readonly onChangeMode: (mode: WritingMode) => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onQuickRepliesMutated?: () => void;
	readonly onRefreshLore?: () => Promise<void>;
}

/** 「设定与写作」签内容：写法、算力档位、故事级预设与快捷指令快绑、模板导出与全量可编辑设定条目。 */
export const NextWorkbenchLoreTab = memo(function NextWorkbenchLoreTab(
	props: NextWorkbenchLoreTabProps,
) {
	const {
		storyId,
		storyTitle,
		settings,
		lore,
		serverVisualStageEnabled,
		onChangeMode,
		onSettingsUpdated,
		onQuickRepliesMutated,
		onRefreshLore,
	} = props;
	const toast = useToast();
	const [computeProfile, setComputeProfile] = useState<RuntimeComputeProfile>(
		() => loadRuntimeComputeProfile(storyId),
	);
	const [presets, setPresets] = useState<readonly WritingPresetDto[]>([]);
	const [selectedPresetId, setSelectedPresetId] = useState("");
	const [quickReplySets, setQuickReplySets] = useState<
		readonly QuickReplySetDto[]
	>([]);
	const [selectedQuickReplyId, setSelectedQuickReplyId] = useState("");
	const [editingLoreId, setEditingLoreId] = useState<string | null>(null);
	const [loreContentDraft, setLoreContentDraft] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setComputeProfile(loadRuntimeComputeProfile(storyId));
	}, [storyId]);

	useEffect(() => {
		if (!storyId) return;
		let cancelled = false;
		void Promise.allSettled([api.listPresets(), api.listQuickReplies()]).then(
			([preRes, qrRes]) => {
				if (cancelled) return;
				if (preRes.status === "fulfilled") {
					setPresets(preRes.value.presets);
					const def =
						preRes.value.presets.find((p) => p.isDefault) ??
						preRes.value.presets[0];
					setSelectedPresetId((prev) => prev || def?.id || "");
				}
				if (qrRes.status === "fulfilled") {
					setQuickReplySets(qrRes.value.sets);
					const cand = qrRes.value.sets.find(
						(s) => !(s.scope === "story" && s.scopeId === storyId),
					);
					setSelectedQuickReplyId((prev) => prev || cand?.id || "");
				}
			},
		);
		return () => {
			cancelled = true;
		};
	}, [storyId]);

	const runBusy = async (fn: () => Promise<void>, fallback: string) => {
		if (!storyId || busy) return;
		setBusy(true);
		try {
			await fn();
		} catch (err) {
			toast(err instanceof Error ? err.message : fallback);
		} finally {
			setBusy(false);
		}
	};

	const handleSaveLore = (entryId: string) =>
		runBusy(async () => {
			const clean = loreContentDraft.trim();
			if (!clean) return;
			await api.call(
				"POST",
				`/api/stories/${encodeURIComponent(storyId)}/lore-copy/${encodeURIComponent(entryId)}`,
				{ content: clean },
			);
			setEditingLoreId(null);
			await onRefreshLore?.();
			toast("已保存设定副本修改");
		}, "保存设定修改失败");

	const handleToggleLoreConst = (entryId: string, constant: boolean) =>
		runBusy(async () => {
			await loreBatchApi.runAction(
				storyId,
				constant ? "unset_constant" : "set_constant",
				[entryId],
			);
			await onRefreshLore?.();
			toast(constant ? "已切换为按需触发" : "已设为常驻设定");
		}, "更新设定常驻状态失败");

	const storySets = quickReplySets.filter(
		(s) => s.scope === "story" && s.scopeId === storyId,
	);
	const bindableSets = quickReplySets.filter(
		(s) => !(s.scope === "story" && s.scopeId === storyId),
	);

	return (
		<div className="next-stack">
			<strong>本故事写法</strong>
			<div className="next-row">
				{(
					[
						["fast", "快速"],
						["plan", "规划"],
						["deep", "深度"],
					] as const
				).map(([mode, label]) => (
					<button
						key={mode}
						type="button"
						className={
							settings?.turnMode === mode
								? "next-btn next-btn-primary"
								: "next-btn"
						}
						onClick={() => onChangeMode(mode)}
					>
						{label}
					</button>
				))}
			</div>

			<strong>后台算力档位（默认轻量，仅手动放宽）</strong>
			<select
				className="next-select"
				aria-label="后台算力档位"
				value={computeProfile}
				data-testid={NEXT_TESTIDS.computeProfileSelect}
				onChange={(event) => {
					const next = saveRuntimeComputeProfile(
						event.target.value as RuntimeComputeProfile,
						{ manualByPlayer: true, storyId },
					);
					setComputeProfile(next);
					toast(`已手动切换后台算力档位：${next}`);
				}}
			>
				{RUNTIME_COMPUTE_PROFILE_OPTIONS.map((opt) => (
					<option key={opt.id} value={opt.id}>
						{opt.label}（{opt.badge}）
					</option>
				))}
			</select>

			<strong>写作预设快绑</strong>
			<div className="next-row">
				<select
					className="next-select"
					style={FLEX1}
					aria-label="选择故事写作预设"
					disabled={busy || presets.length === 0}
					value={selectedPresetId}
					data-testid={NEXT_TESTIDS.workbenchPresetSelect}
					onChange={(e) => setSelectedPresetId(e.target.value)}
				>
					{presets.length === 0 ? (
						<option value="">暂无预设</option>
					) : (
						presets.map((p) => (
							<option key={p.id} value={p.id}>
								{p.isDefault ? "★ " : ""}
								{p.name}
							</option>
						))
					)}
				</select>
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={busy || !selectedPresetId}
					data-testid={NEXT_TESTIDS.workbenchPresetApplyBtn}
					onClick={() =>
						void runBusy(async () => {
							if (!selectedPresetId) return;
							const d = await api.getPreset(selectedPresetId);
							await api.applyStoryPreset(storyId, {
								preset: d.rawJson,
								name: d.name,
							});
							const nextSettings = await api.getSettings(storyId);
							onSettingsUpdated?.(nextSettings);
							toast(`已套用写作预设「${d.name}」`);
						}, "套用写作预设失败")
					}
				>
					套用到本故事
				</button>
			</div>

			<strong>本故事快捷指令</strong>
			{storySets.length > 0 ? (
				storySets.map((set) => (
					<div key={set.id} className="next-card next-row" style={CARD_ROW}>
						<div>
							<div>{set.name}</div>
							<div className="next-muted">
								{set.items.length} 条 · {set.enabled ? "已启用" : "已停用"}
							</div>
						</div>
						<button
							type="button"
							className="next-btn"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.workbenchQuickReplyTogglePrefix}${set.id}`}
							onClick={() =>
								void runBusy(async () => {
									const u = await api.updateQuickReplySet(set.id, {
										enabled: !set.enabled,
									});
									setQuickReplySets((prev) =>
										prev.map((i) => (i.id === u.id ? u : i)),
									);
									onQuickRepliesMutated?.();
									toast(
										u.enabled ? `已启用「${u.name}」` : `已停用「${u.name}」`,
									);
								}, "切换快捷指令失败")
							}
						>
							{set.enabled ? "停用" : "启用"}
						</button>
					</div>
				))
			) : (
				<p className="next-muted">当前尚未绑定故事专属快捷指令集</p>
			)}
			{bindableSets.length > 0 ? (
				<div className="next-row">
					<select
						className="next-select"
						style={FLEX1}
						aria-label="选择要绑定的快捷指令集"
						disabled={busy}
						value={selectedQuickReplyId}
						onChange={(e) => setSelectedQuickReplyId(e.target.value)}
					>
						<option value="">选择快捷指令集…</option>
						{bindableSets.map((s) => (
							<option key={s.id} value={s.id}>
								{s.name}（{s.items.length} 条）
							</option>
						))}
					</select>
					<button
						type="button"
						className="next-btn"
						disabled={busy || !selectedQuickReplyId}
						data-testid={NEXT_TESTIDS.workbenchQuickReplyBindBtn}
						onClick={() =>
							void runBusy(async () => {
								if (!selectedQuickReplyId) return;
								const u = await api.updateQuickReplySet(selectedQuickReplyId, {
									scope: "story",
									scopeId: storyId,
									enabled: true,
								});
								setQuickReplySets((prev) =>
									prev.map((i) => (i.id === u.id ? u : i)),
								);
								setSelectedQuickReplyId("");
								onQuickRepliesMutated?.();
								toast(`已将「${u.name}」绑定并应用到当前故事`);
							}, "绑定快捷指令失败")
						}
					>
						绑定到本故事
					</button>
				</div>
			) : null}

			<strong>模板导出</strong>
			<div className="next-row">
				<button
					type="button"
					className="next-btn"
					data-testid={NEXT_TESTIDS.exportTemplateBtn}
					onClick={() =>
						void exportStoryTemplateFile(storyId, { fallbackTitle: storyTitle })
					}
				>
					导出故事模板
				</button>
			</div>

			<strong>本故事设定（{lore?.entries.length ?? 0}）</strong>
			{lore && lore.entries.length > 0 ? (
				lore.entries.map((entry) => {
					const editing = editingLoreId === entry.id;
					return (
						<div
							key={entry.id}
							className="next-card next-stack"
							style={{ padding: "8px 10px", gap: "6px" }}
						>
							<div className="next-row" style={ROW_SP}>
								<div style={{ minWidth: 0, flex: 1 }}>
									<div>{entry.name}</div>
									<div className="next-muted">
										{entry.constant ? "常驻" : "按需触发"}
									</div>
								</div>
								<div className="next-row" style={{ flexShrink: 0, gap: "4px" }}>
									<button
										type="button"
										className={
											entry.constant ? "next-btn next-btn-primary" : "next-btn"
										}
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.wbLoreToggleConstPrefix}${entry.id}`}
										onClick={() =>
											void handleToggleLoreConst(entry.id, entry.constant)
										}
									>
										{entry.constant ? "取消常驻" : "设为常驻"}
									</button>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.wbLoreEditBtnPrefix}${entry.id}`}
										onClick={() => {
											if (editing) return setEditingLoreId(null);
											setEditingLoreId(entry.id);
											setLoreContentDraft(entry.content);
										}}
									>
										{editing ? "取消" : "编辑"}
									</button>
								</div>
							</div>
							{editing ? (
								<div className="next-stack" style={{ gap: "6px" }}>
									<textarea
										className="next-input"
										rows={3}
										aria-label={`编辑设定 ${entry.name}`}
										disabled={busy}
										value={loreContentDraft}
										data-testid={`${NEXT_TESTIDS.wbLoreEditInputPrefix}${entry.id}`}
										onChange={(e) => setLoreContentDraft(e.target.value)}
									/>
									<button
										type="button"
										className="next-btn next-btn-primary"
										disabled={busy || !loreContentDraft.trim()}
										data-testid={`${NEXT_TESTIDS.wbLoreEditSavePrefix}${entry.id}`}
										onClick={() => void handleSaveLore(entry.id)}
									>
										保存设定
									</button>
								</div>
							) : null}
						</div>
					);
				})
			) : (
				<p className="next-muted">暂无设定条目</p>
			)}

			<NextWorkbenchVisualStageSlot
				storyId={storyId}
				settings={settings}
				serverVisualStageEnabled={serverVisualStageEnabled}
				onSettingsUpdated={onSettingsUpdated}
			/>
		</div>
	);
});
