import type {
	QuickReplyItemDto,
	QuickReplyScope,
	QuickReplySetDto,
	QuickReplySetExportDto,
} from "@dramaticer/protocol";
import { useCallback, useMemo, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StoryBindBar } from "./StoryBindBar";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import { parseImportedQuickReplySets } from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	downloadJson,
	readErrorMessage,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

interface QuickReplyDraft {
	readonly id: string | null;
	readonly name: string;
	readonly scope: QuickReplyScope;
	readonly scopeId: string;
	readonly description: string;
	readonly enabled: boolean;
	readonly items: readonly QuickReplyItemDto[];
}

const EMPTY_SET: QuickReplyDraft = {
	id: null,
	name: "",
	scope: "global",
	scopeId: "",
	description: "",
	enabled: true,
	items: [],
};

const SCOPE_LABEL: Record<QuickReplyScope, string> = {
	global: "全局",
	profile: "角色档案",
	story: "指定故事",
};

function toDraft(set: QuickReplySetDto): QuickReplyDraft {
	return {
		id: set.id,
		name: set.name,
		scope: set.scope,
		scopeId: set.scopeId ?? "",
		description: set.description,
		enabled: set.enabled,
		items: set.items,
	};
}

/** 快捷指令工作室：管理 global/profile/story 作用域指令集、条目增删改排与 JSON 导入导出。 */
export function QuickRepliesStudio() {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listQuickReplies(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.quickReplies, fetcher);
	const sets = res.data?.sets ?? [];

	const [selectedStoryId, setSelectedStoryId] = useState("");
	const [scopeFilter, setScopeFilter] = useState("all");
	const [draft, setDraft] = useState<QuickReplyDraft>(EMPTY_SET);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	const visibleSets = useMemo(() => {
		if (scopeFilter === "all") return sets;
		if (scopeFilter === "story" && selectedStoryId) {
			return sets.filter(
				(s) => s.scope === "story" && s.scopeId === selectedStoryId,
			);
		}
		return sets.filter((s) => s.scope === scopeFilter);
	}, [sets, scopeFilter, selectedStoryId]);

	const addItem = () => {
		const next: QuickReplyItemDto = {
			id: `qr-${Date.now()}-${draft.items.length}`,
			label: `快捷指令 ${draft.items.length + 1}`,
			message: "",
			order: draft.items.length,
		};
		setDraft((prev) => ({ ...prev, items: [...prev.items, next] }));
	};

	const patchItem = (id: string, patch: Partial<QuickReplyItemDto>) => {
		setDraft((prev) => ({
			...prev,
			items: prev.items.map((item) =>
				item.id === id ? { ...item, ...patch } : item,
			),
		}));
	};

	const moveItem = (index: number, delta: -1 | 1) => {
		const target = index + delta;
		if (target < 0 || target >= draft.items.length) return;
		setDraft((prev) => {
			const next = [...prev.items];
			const [moved] = next.splice(index, 1);
			if (moved) next.splice(target, 0, moved);
			return {
				...prev,
				items: next.map((it, order) => ({ ...it, order })),
			};
		});
	};

	const handleSave = async () => {
		if (!draft.name.trim()) {
			setNotice({ text: "请填写快捷指令集名称", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		const body = {
			name: draft.name.trim(),
			scope: draft.scope,
			scopeId: draft.scope === "global" ? null : draft.scopeId.trim() || null,
			description: draft.description,
			enabled: draft.enabled,
			items: draft.items.map((item, order) => ({ ...item, order })),
		};
		try {
			const saved =
				draft.id === null
					? await api.createQuickReplySet(body)
					: await api.updateQuickReplySet(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.quickReplies, true);
			setNotice({ text: `已保存快捷指令集「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		try {
			await api.deleteQuickReplySet(draft.id);
			setDraft(EMPTY_SET);
			store.invalidate(STUDIO_RESOURCE_KEYS.quickReplies, true);
			setNotice({ text: "快捷指令集已删除" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleBindToStory = async () => {
		if (!selectedStoryId) return;
		const name = draft.name.trim() || "故事快捷指令集";
		setBusy(true);
		setNotice(null);
		const body = {
			name,
			scope: "story" as const,
			scopeId: selectedStoryId,
			description: draft.description,
			enabled: true,
			items: draft.items.map((item, order) => ({ ...item, order })),
		};
		try {
			const saved =
				draft.id === null
					? await api.createQuickReplySet(body)
					: await api.updateQuickReplySet(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.quickReplies, true);
			setNotice({ text: `已将「${saved.name}」绑定并应用到当前故事` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleExport = () => {
		const payload: QuickReplySetExportDto = {
			version: 1,
			exportedAt: new Date().toISOString(),
			sets: draft.id ? sets.filter((s) => s.id === draft.id) : sets,
		};
		downloadJson("quick-replies.json", payload);
	};

	const handleImport = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedQuickReplySets(
				await file.text(),
				file.name,
			);
			let lastCreated: QuickReplySetDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createQuickReplySet(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.quickReplies, true);
			if (lastCreated) setDraft(toDraft(lastCreated));
			setNotice({ text: `已导入 ${incoming.length} 个快捷指令集` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-quick-replies">
			<section className="studio-card" aria-label="快捷指令集列表">
				<div className="studio-bar">
					<strong className="studio-bar-grow">快捷指令集</strong>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						onClick={() => {
							setDraft(EMPTY_SET);
							setNotice(null);
						}}
					>
						新建
					</button>
				</div>
				<div className="studio-bar">
					<button type="button" className="studio-btn" onClick={handleExport}>
						导出 JSON
					</button>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioQuickRepliesImportInput}
							onChange={(e) => {
								const file = e.target.files?.[0] ?? null;
								e.target.value = "";
								void handleImport(file);
							}}
						/>
					</label>
				</div>
				<div className="studio-list">
					{visibleSets.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading" ? "加载中…" : "暂无快捷指令集"}
						</p>
					) : (
						visibleSets.map((s) => (
							<button
								key={s.id}
								type="button"
								className="studio-item"
								data-active={draft.id === s.id ? "true" : undefined}
								onClick={() => {
									setDraft(toDraft(s));
									setNotice(null);
								}}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">
										{s.name}{" "}
										<span className="studio-badge">{SCOPE_LABEL[s.scope]}</span>
									</span>
									<span className="studio-item-sub">
										{s.items.length} 条指令 · {s.enabled ? "已启用" : "已停用"}
									</span>
								</span>
							</button>
						))
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="快捷指令集编辑">
				{notice ? (
					<output
						className={
							notice.error ? "studio-notice studio-notice-err" : "studio-notice"
						}
					>
						{notice.text}
					</output>
				) : null}
				<StoryBindBar
					selectedStoryId={selectedStoryId}
					onSelectStoryId={setSelectedStoryId}
					scopeFilter={scopeFilter}
					scopeOptions={[
						{ value: "all", label: "全部作用域" },
						{ value: "global", label: "全局" },
						{ value: "profile", label: "角色档案" },
						{ value: "story", label: "当前故事" },
					]}
					onScopeFilterChange={setScopeFilter}
					canBind={draft.id !== null || draft.name.trim().length > 0}
					busy={busy}
					onBindToStory={() => void handleBindToStory()}
				/>
				<div className="studio-bar">
					<input
						className="studio-input studio-bar-grow"
						aria-label="指令集名称"
						placeholder="指令集名称"
						value={draft.name}
						onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
					/>
					<label className="studio-check">
						<input
							type="checkbox"
							checked={draft.enabled}
							onChange={(e) =>
								setDraft((d) => ({ ...d, enabled: e.target.checked }))
							}
						/>
						启用
					</label>
					<StudioDeleteConfirm
						targetId={draft.id}
						targetLabel={draft.name}
						disabled={busy}
						triggerTestId={NEXT_TESTIDS.studioQuickRepliesDeleteBtn}
						confirmTestId={NEXT_TESTIDS.studioQuickRepliesDeleteConfirm}
						cancelTestId={NEXT_TESTIDS.studioQuickRepliesDeleteCancel}
						onConfirm={handleDelete}
					/>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						onClick={() => void handleSave()}
					>
						保存指令集
					</button>
				</div>

				<div className="studio-grid">
					<label className="studio-field">
						作用域
						<select
							className="studio-select"
							value={draft.scope}
							onChange={(e) =>
								setDraft((d) => ({
									...d,
									scope: e.target.value as QuickReplyScope,
								}))
							}
						>
							<option value="global">全局（global）</option>
							<option value="profile">角色档案（profile）</option>
							<option value="story">指定故事（story）</option>
						</select>
					</label>
					<label className="studio-field">
						作用域目标 ID（全局可留空）
						<input
							className="studio-input studio-mono"
							disabled={draft.scope === "global"}
							value={draft.scopeId}
							onChange={(e) =>
								setDraft((d) => ({ ...d, scopeId: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						说明
						<input
							className="studio-input"
							value={draft.description}
							onChange={(e) =>
								setDraft((d) => ({ ...d, description: e.target.value }))
							}
						/>
					</label>
				</div>

				<div className="studio-bar" style={{ marginTop: "var(--s-3)" }}>
					<strong className="studio-bar-grow">快捷指令条目</strong>
					<button type="button" className="studio-btn" onClick={addItem}>
						+ 添加指令
					</button>
				</div>
				<div className="studio-sublist">
					{draft.items.map((item, idx) => (
						<div key={item.id} className="studio-card">
							<div className="studio-bar">
								<input
									className="studio-input studio-bar-grow"
									aria-label="按钮标签"
									placeholder="按钮标签"
									value={item.label}
									onChange={(e) =>
										patchItem(item.id, { label: e.target.value })
									}
								/>
								<label className="studio-check">
									<input
										type="checkbox"
										checked={item.preventAutoExecute === true}
										onChange={(e) =>
											patchItem(item.id, {
												preventAutoExecute: e.target.checked,
											})
										}
									/>
									仅填入写作台
								</label>
								<button
									type="button"
									className="studio-btn"
									disabled={idx === 0}
									onClick={() => moveItem(idx, -1)}
								>
									↑
								</button>
								<button
									type="button"
									className="studio-btn"
									disabled={idx === draft.items.length - 1}
									onClick={() => moveItem(idx, 1)}
								>
									↓
								</button>
								<StudioDeleteConfirm
									targetId={item.id}
									targetLabel={item.label}
									triggerTestId={NEXT_TESTIDS.studioQuickRepliesItemDeleteBtn}
									confirmTestId={
										NEXT_TESTIDS.studioQuickRepliesItemDeleteConfirm
									}
									cancelTestId={NEXT_TESTIDS.studioQuickRepliesItemDeleteCancel}
									onConfirm={() =>
										setDraft((prev) => ({
											...prev,
											items: prev.items.filter((it) => it.id !== item.id),
										}))
									}
								/>
							</div>
							<textarea
								className="studio-textarea"
								aria-label="指令发送内容"
								placeholder="点击后填入或发送的指令正文…"
								value={item.message}
								onChange={(e) =>
									patchItem(item.id, { message: e.target.value })
								}
							/>
						</div>
					))}
				</div>
			</section>
		</div>
	);
}
