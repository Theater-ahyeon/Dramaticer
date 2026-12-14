import type { LoreLibraryDto, LoreLibraryEntryDto } from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StoryBindBar } from "./StoryBindBar";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import {
	createDefaultLoreEntry,
	parseImportedLoreLibraries,
} from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	readErrorMessage,
	splitCsv,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

interface LibraryDraft {
	readonly id: string | null;
	readonly name: string;
	readonly description: string;
	readonly entries: readonly LoreLibraryEntryDto[];
}

const EMPTY_LIB: LibraryDraft = {
	id: null,
	name: "",
	description: "",
	entries: [],
};

function toDraft(lib: LoreLibraryDto): LibraryDraft {
	return {
		id: lib.id,
		name: lib.name,
		description: lib.description,
		entries: lib.entries,
	};
}

const ENTRY_BOOL_FLAGS = [
	["caseSensitive", "区分大小写"],
	["wholeWord", "全词匹配"],
	["useRecursion", "允许递归触发"],
	["preventRecursion", "禁止进一步递归"],
	["delayScanRecursion", "延后递归扫描"],
	["vectorized", "向量检索增强"],
] as const;

function numOrNull(raw: string): number | null {
	if (!raw.trim()) return null;
	const n = Number.parseInt(raw, 10);
	return Number.isNaN(n) || n < 0 ? null : n;
}

function nonNegInt(raw: string, fallback = 0): number {
	const n = Number.parseInt(raw, 10);
	return Number.isNaN(n) || n < 0 ? fallback : n;
}

/** 全局设定库工作室：管理设定库及条目完整触发与递归规则。 */
export function LoreLibrariesStudio() {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listLoreLibraries(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.loreLibraries, fetcher);
	const libraries = res.data?.libraries ?? [];

	const [selectedStoryId, setSelectedStoryId] = useState("");
	const [scopeFilter, setScopeFilter] = useState("all");
	const [boundLibraryIds, setBoundLibraryIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [draft, setDraft] = useState<LibraryDraft>(EMPTY_LIB);
	const [entryId, setEntryId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	useEffect(() => {
		if (!selectedStoryId) {
			setBoundLibraryIds(new Set());
			return;
		}
		let cancelled = false;
		api
			.listStoryLoreLibraries(selectedStoryId)
			.then((linksRes) => {
				if (cancelled) return;
				setBoundLibraryIds(
					new Set(
						linksRes.links.filter((l) => l.enabled).map((l) => l.libraryId),
					),
				);
			})
			.catch(() => {
				if (!cancelled) setBoundLibraryIds(new Set());
			});
		return () => {
			cancelled = true;
		};
	}, [api, selectedStoryId]);

	const visibleLibraries = useMemo(
		() =>
			scopeFilter === "bound"
				? libraries.filter((lib) => boundLibraryIds.has(lib.id))
				: libraries,
		[libraries, scopeFilter, boundLibraryIds],
	);
	const activeEntry =
		draft.entries.find((e) => e.id === entryId) ?? draft.entries[0] ?? null;

	const patchEntry = (patch: Partial<LoreLibraryEntryDto>) => {
		if (!activeEntry) return;
		setDraft((prev) => ({
			...prev,
			entries: prev.entries.map((item) =>
				item.id === activeEntry.id ? { ...item, ...patch } : item,
			),
		}));
	};

	const addEntry = () => {
		const next = createDefaultLoreEntry(draft.entries.length);
		setDraft((prev) => ({ ...prev, entries: [...prev.entries, next] }));
		setEntryId(next.id);
	};

	const removeEntry = (id: string) => {
		setDraft((prev) => ({
			...prev,
			entries: prev.entries.filter((e) => e.id !== id),
		}));
		if (entryId === id) setEntryId(null);
	};
	const handleSave = async () => {
		if (!draft.name.trim()) {
			setNotice({ text: "请填写设定库名称", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		try {
			const body = {
				name: draft.name.trim(),
				description: draft.description,
				entries: draft.entries,
			};
			const saved =
				draft.id === null
					? await api.createLoreLibrary(body)
					: await api.updateLoreLibrary(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.loreLibraries, true);
			setNotice({ text: `已保存设定库「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		setNotice(null);
		try {
			await api.deleteLoreLibrary(draft.id);
			setDraft(EMPTY_LIB);
			setEntryId(null);
			store.invalidate(STUDIO_RESOURCE_KEYS.loreLibraries, true);
			setNotice({ text: "设定库已删除" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleImport = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedLoreLibraries(await file.text(), file.name);
			let lastCreated: LoreLibraryDto | null = null;
			for (const lib of incoming) {
				lastCreated = await api.createLoreLibrary(lib);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.loreLibraries, true);
			if (lastCreated) {
				setDraft(toDraft(lastCreated));
				setEntryId(lastCreated.entries[0]?.id ?? null);
			}
			setNotice({ text: `已导入 ${incoming.length} 个设定库` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleBindToStory = async () => {
		if (!selectedStoryId || !draft.id) return;
		setBusy(true);
		setNotice(null);
		try {
			const resLinks = await api.putStoryLoreLibraries(selectedStoryId, {
				libraryId: draft.id,
				enabled: true,
				priority: 0,
			});
			setBoundLibraryIds(
				new Set(
					resLinks.links.filter((l) => l.enabled).map((l) => l.libraryId),
				),
			);
			setNotice({ text: `已将设定库「${draft.name}」绑定并应用到当前故事` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleUnbindFromStory = async () => {
		if (!selectedStoryId || !draft.id) return;
		setBusy(true);
		setNotice(null);
		try {
			await api.deleteStoryLoreLibrary(selectedStoryId, draft.id);
			setBoundLibraryIds((prev) => {
				const next = new Set(prev);
				next.delete(draft.id as string);
				return next;
			});
			setNotice({ text: `已解除设定库「${draft.name}」的故事绑定` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-lore">
			<section className="studio-card" aria-label="设定库列表">
				<div className="studio-bar">
					<strong className="studio-bar-grow">全局设定库</strong>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioLoreImportInput}
							onChange={(e) => {
								const file = e.target.files?.[0] ?? null;
								e.target.value = "";
								void handleImport(file);
							}}
						/>
					</label>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						onClick={() => {
							setDraft(EMPTY_LIB);
							setEntryId(null);
							setNotice(null);
						}}
					>
						新建库
					</button>
				</div>
				<div className="studio-list">
					{visibleLibraries.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading" ? "加载中…" : "暂无设定库"}
						</p>
					) : (
						visibleLibraries.map((lib) => (
							<button
								key={lib.id}
								type="button"
								className="studio-item"
								data-active={draft.id === lib.id ? "true" : undefined}
								onClick={() => {
									setDraft(toDraft(lib));
									setEntryId(lib.entries[0]?.id ?? null);
									setNotice(null);
								}}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">
										{lib.name}
										{boundLibraryIds.has(lib.id) ? (
											<span className="studio-badge studio-badge-accent">
												已绑定
											</span>
										) : null}
									</span>
									<span className="studio-item-sub">
										{lib.entries.length} 条目 · {lib.description || "无描述"}
									</span>
								</span>
							</button>
						))
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="设定库编辑">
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
						{ value: "all", label: "全部设定库" },
						{ value: "bound", label: "仅已绑定当前故事" },
					]}
					onScopeFilterChange={setScopeFilter}
					canBind={draft.id !== null}
					isBound={draft.id !== null && boundLibraryIds.has(draft.id)}
					busy={busy}
					onBindToStory={() => void handleBindToStory()}
					onUnbindFromStory={() => void handleUnbindFromStory()}
				/>
				<div className="studio-bar">
					<input
						className="studio-input studio-bar-grow"
						placeholder="设定库名称"
						aria-label="设定库名称"
						value={draft.name}
						onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
					/>
					<button type="button" className="studio-btn" onClick={addEntry}>
						+ 条目
					</button>
					<StudioDeleteConfirm
						targetId={draft.id}
						targetLabel={draft.name}
						buttonLabel="删除库"
						disabled={busy}
						triggerTestId={NEXT_TESTIDS.studioLoreDeleteBtn}
						confirmTestId={NEXT_TESTIDS.studioLoreDeleteConfirm}
						cancelTestId={NEXT_TESTIDS.studioLoreDeleteCancel}
						onConfirm={handleDelete}
					/>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						onClick={() => void handleSave()}
					>
						保存设定库
					</button>
				</div>
				<label className="studio-field" style={{ marginBottom: "var(--s-3)" }}>
					描述
					<input
						className="studio-input"
						value={draft.description}
						onChange={(e) =>
							setDraft((d) => ({ ...d, description: e.target.value }))
						}
					/>
				</label>

				<div className="studio-sublist">
					{draft.entries.map((entry) => (
						<div key={entry.id} className="studio-row">
							<input
								type="checkbox"
								aria-label={`启用 ${entry.name}`}
								checked={entry.enabled}
								onChange={(e) =>
									setDraft((prev) => ({
										...prev,
										entries: prev.entries.map((it) =>
											it.id === entry.id
												? { ...it, enabled: e.target.checked }
												: it,
										),
									}))
								}
							/>
							<button
								type="button"
								className="studio-item studio-bar-grow"
								data-active={activeEntry?.id === entry.id ? "true" : undefined}
								onClick={() => setEntryId(entry.id)}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">{entry.name}</span>
									<span className="studio-item-sub">
										{entry.keywords.join(", ") || "常驻 / 无关键词"} ·{" "}
										{entry.position}/{entry.role}
									</span>
								</span>
							</button>
							<StudioDeleteConfirm
								targetId={entry.id}
								targetLabel={entry.name}
								triggerTestId={NEXT_TESTIDS.studioLoreEntryDeleteBtn}
								confirmTestId={NEXT_TESTIDS.studioLoreEntryDeleteConfirm}
								cancelTestId={NEXT_TESTIDS.studioLoreEntryDeleteCancel}
								onConfirm={() => removeEntry(entry.id)}
							/>
						</div>
					))}
				</div>

				{activeEntry ? (
					<div className="studio-grid" style={{ marginTop: "var(--s-3)" }}>
						<label className="studio-field">
							条目名称
							<input
								className="studio-input"
								value={activeEntry.name}
								onChange={(e) => patchEntry({ name: e.target.value })}
							/>
						</label>
						<label className="studio-field">
							关键词逻辑
							<select
								className="studio-select"
								value={activeEntry.keywordLogic}
								onChange={(e) =>
									patchEntry({
										keywordLogic: e.target
											.value as LoreLibraryEntryDto["keywordLogic"],
									})
								}
							>
								<option value="any">任一命中（ANY）</option>
								<option value="and">全部命中（AND）</option>
								<option value="not">排除次关键词（NOT）</option>
								<option value="not_all">非全命中（NOT_ALL）</option>
							</select>
						</label>
						<label className="studio-field">
							主关键词（逗号分隔）
							<input
								className="studio-input"
								value={activeEntry.keywords.join(", ")}
								onChange={(e) =>
									patchEntry({ keywords: splitCsv(e.target.value) })
								}
							/>
						</label>
						<label className="studio-field">
							次关键词（逗号分隔）
							<input
								className="studio-input"
								value={activeEntry.secondaryKeywords.join(", ")}
								onChange={(e) =>
									patchEntry({ secondaryKeywords: splitCsv(e.target.value) })
								}
							/>
						</label>
						<label className="studio-field studio-field-full">
							条目正文
							<textarea
								className="studio-textarea"
								value={activeEntry.content}
								onChange={(e) => patchEntry({ content: e.target.value })}
							/>
						</label>
						<div className="studio-grid-3 studio-field-full">
							<label className="studio-field">
								注入位置
								<select
									className="studio-select"
									value={activeEntry.position}
									onChange={(e) =>
										patchEntry({
											position: e.target
												.value as LoreLibraryEntryDto["position"],
										})
									}
								>
									<option value="before">前置（before）</option>
									<option value="after">后置（after）</option>
								</select>
							</label>
							<label className="studio-field">
								注入角色
								<select
									className="studio-select"
									value={activeEntry.role}
									onChange={(e) =>
										patchEntry({
											role: e.target.value as LoreLibraryEntryDto["role"],
										})
									}
								>
									<option value="system">system</option>
									<option value="user">user</option>
									<option value="assistant">assistant</option>
								</select>
							</label>
							<label className="studio-field">
								深度（留空默认）
								<input
									type="number"
									min={0}
									className="studio-input"
									value={activeEntry.depth ?? ""}
									onChange={(e) =>
										patchEntry({ depth: numOrNull(e.target.value) })
									}
								/>
							</label>
							<label className="studio-field">
								触发概率（0-100）
								<input
									type="number"
									min={0}
									max={100}
									className="studio-input"
									value={activeEntry.probability}
									onChange={(e) =>
										patchEntry({
											probability: Math.min(
												100,
												nonNegInt(e.target.value, 100),
											),
										})
									}
								/>
							</label>
							<label className="studio-field">
								粘性（Sticky）
								<input
									type="number"
									min={0}
									className="studio-input"
									value={activeEntry.sticky ?? ""}
									onChange={(e) =>
										patchEntry({ sticky: numOrNull(e.target.value) })
									}
								/>
							</label>
							<label className="studio-field">
								冷却 / 延迟
								<div className="studio-bar" style={{ marginBottom: 0 }}>
									<input
										type="number"
										min={0}
										aria-label="冷却"
										className="studio-input"
										value={activeEntry.cooldown}
										onChange={(e) =>
											patchEntry({ cooldown: nonNegInt(e.target.value) })
										}
									/>
									<input
										type="number"
										min={0}
										aria-label="延迟"
										className="studio-input"
										value={activeEntry.delay}
										onChange={(e) =>
											patchEntry({ delay: nonNegInt(e.target.value) })
										}
									/>
								</div>
							</label>
						</div>
						<div className="studio-bar studio-field-full">
							{ENTRY_BOOL_FLAGS.map(([key, label]) => (
								<label key={key} className="studio-check">
									<input
										type="checkbox"
										checked={activeEntry[key]}
										onChange={(e) => patchEntry({ [key]: e.target.checked })}
									/>
									{label}
								</label>
							))}
						</div>
					</div>
				) : null}
			</section>
		</div>
	);
}
