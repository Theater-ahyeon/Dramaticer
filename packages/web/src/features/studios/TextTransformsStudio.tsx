import type { TextTransformDto } from "@dramaticer/protocol";
import { useCallback, useMemo, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StoryBindBar } from "./StoryBindBar";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import { parseImportedTextTransforms } from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	readErrorMessage,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

interface TransformDraft {
	readonly id: string | null;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimText: string;
	readonly disabled: boolean;
	readonly displayOnly: boolean;
	readonly promptOnly: boolean;
	readonly minDepth: string;
	readonly maxDepth: string;
	readonly sortOrder: number;
}

const EMPTY_TRANSFORM: TransformDraft = {
	id: null,
	name: "",
	findRegex: "",
	replaceString: "",
	trimText: "",
	disabled: false,
	displayOnly: true,
	promptOnly: false,
	minDepth: "",
	maxDepth: "",
	sortOrder: 0,
};

function toDraft(t: TextTransformDto): TransformDraft {
	return {
		id: t.id,
		name: t.name,
		findRegex: t.findRegex,
		replaceString: t.replaceString,
		trimText: t.trimStrings.join("\n"),
		disabled: t.disabled,
		displayOnly: t.displayOnly,
		promptOnly: t.promptOnly,
		minDepth: t.minDepth === null ? "" : String(t.minDepth),
		maxDepth: t.maxDepth === null ? "" : String(t.maxDepth),
		sortOrder: t.sortOrder,
	};
}

function parseDepth(raw: string): number | null {
	if (!raw.trim()) return null;
	const n = Number.parseInt(raw, 10);
	return Number.isNaN(n) || n < 0 ? null : n;
}

function runSamplePreview(
	sample: string,
	findRegex: string,
	replaceString: string,
	trimLines: readonly string[],
): { readonly output: string; readonly error: string | null } {
	if (!findRegex) return { output: sample, error: null };
	try {
		const re = new RegExp(findRegex, "gu");
		const output = sample.replace(re, (...args) => {
			let matchText = String(args[0] ?? "");
			for (const trim of trimLines) {
				if (trim) matchText = matchText.split(trim).join("");
			}
			return replaceString.replace(/\{\{match\}\}/g, matchText);
		});
		return { output, error: null };
	} catch (err) {
		return { output: sample, error: readErrorMessage(err) };
	}
}

function readBoundStoryIds(ext: Readonly<Record<string, unknown>>): string[] {
	const raw = ext.storyIds;
	return Array.isArray(raw)
		? raw.filter((v): v is string => typeof v === "string" && v.length > 0)
		: [];
}

/** 全局文本变换工作室（I8 派生视图变换）：增删改、启停、排序与实时正则预览。 */
export function TextTransformsStudio() {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listTextTransforms(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.textTransforms, fetcher);
	const transforms = res.data?.transforms ?? [];

	const [selectedStoryId, setSelectedStoryId] = useState("");
	const [scopeFilter, setScopeFilter] = useState("all");
	const [draft, setDraft] = useState<TransformDraft>(EMPTY_TRANSFORM);
	const [sampleInput, setSampleInput] = useState(
		"示例正文：<think>草稿</think>风声渐起。",
	);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	const trimStrings = useMemo(
		() =>
			draft.trimText
				.split("\n")
				.map((s) => s.trim())
				.filter((s) => s.length > 0),
		[draft.trimText],
	);

	const preview = useMemo(
		() =>
			runSamplePreview(
				sampleInput,
				draft.findRegex,
				draft.replaceString,
				trimStrings,
			),
		[sampleInput, draft.findRegex, draft.replaceString, trimStrings],
	);

	const handleSave = async () => {
		if (!draft.name.trim() || !draft.findRegex) {
			setNotice({ text: "请填写规则名称与匹配正则", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		const body = {
			name: draft.name.trim(),
			findRegex: draft.findRegex,
			replaceString: draft.replaceString,
			trimStrings,
			placement: [
				...(draft.displayOnly ? ["display"] : []),
				...(draft.promptOnly ? ["prompt"] : []),
			],
			disabled: draft.disabled,
			displayOnly: draft.displayOnly,
			promptOnly: draft.promptOnly,
			minDepth: parseDepth(draft.minDepth),
			maxDepth: parseDepth(draft.maxDepth),
			sortOrder: draft.sortOrder,
		};
		try {
			const saved =
				draft.id === null
					? await api.createTextTransform(body)
					: await api.updateTextTransform(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
			setNotice({ text: `已保存规则「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleToggle = async (item: TextTransformDto) => {
		setBusy(true);
		try {
			await api.updateTextTransform(item.id, { disabled: !item.disabled });
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleMove = async (index: number, delta: -1 | 1) => {
		const target = index + delta;
		const a = transforms[index];
		const b = transforms[target];
		if (!a || !b) return;
		setBusy(true);
		try {
			const orderA = b.sortOrder === a.sortOrder ? target : b.sortOrder;
			const orderB = b.sortOrder === a.sortOrder ? index : a.sortOrder;
			await Promise.all([
				api.updateTextTransform(a.id, { sortOrder: orderA }),
				api.updateTextTransform(b.id, { sortOrder: orderB }),
			]);
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const activeTransform = useMemo(
		() => transforms.find((t) => t.id === draft.id) ?? null,
		[transforms, draft.id],
	);

	const visibleTransforms = useMemo(() => {
		if (scopeFilter === "global") {
			return transforms.filter((t) => readBoundStoryIds(t.ext).length === 0);
		}
		if (scopeFilter === "bound" && selectedStoryId) {
			return transforms.filter((t) =>
				readBoundStoryIds(t.ext).includes(selectedStoryId),
			);
		}
		return transforms;
	}, [transforms, scopeFilter, selectedStoryId]);

	const handleBindToStory = async () => {
		if (!selectedStoryId || !activeTransform) return;
		setBusy(true);
		setNotice(null);
		try {
			const prevIds = readBoundStoryIds(activeTransform.ext);
			const nextIds = prevIds.includes(selectedStoryId)
				? prevIds
				: [...prevIds, selectedStoryId];
			const saved = await api.updateTextTransform(activeTransform.id, {
				disabled: false,
				ext: { ...activeTransform.ext, storyIds: nextIds },
			});
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
			setNotice({ text: `已将规则「${saved.name}」绑定并应用到当前故事` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleUnbindFromStory = async () => {
		if (!selectedStoryId || !activeTransform) return;
		setBusy(true);
		setNotice(null);
		try {
			const nextIds = readBoundStoryIds(activeTransform.ext).filter(
				(id) => id !== selectedStoryId,
			);
			const saved = await api.updateTextTransform(activeTransform.id, {
				ext: { ...activeTransform.ext, storyIds: nextIds },
			});
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
			setNotice({ text: `已解除规则「${saved.name}」的当前故事绑定` });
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
			const incoming = parseImportedTextTransforms(
				await file.text(),
				file.name,
			);
			let lastCreated: TextTransformDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createTextTransform(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
			if (lastCreated) setDraft(toDraft(lastCreated));
			setNotice({ text: `已导入 ${incoming.length} 条文本变换规则` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		try {
			await api.deleteTextTransform(draft.id);
			setDraft(EMPTY_TRANSFORM);
			store.invalidate(STUDIO_RESOURCE_KEYS.textTransforms, true);
			setNotice({ text: "文本变换规则已删除" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-transforms">
			<section className="studio-card" aria-label="文本变换规则列表">
				<div className="studio-bar">
					<strong className="studio-bar-grow">全局文本变换</strong>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioTransformsImportInput}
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
							setDraft({ ...EMPTY_TRANSFORM, sortOrder: transforms.length });
							setNotice(null);
						}}
					>
						新建规则
					</button>
				</div>
				<div className="studio-list">
					{visibleTransforms.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading" ? "加载中…" : "暂无文本变换规则"}
						</p>
					) : (
						visibleTransforms.map((item, idx) => (
							<div key={item.id} className="studio-row">
								<input
									type="checkbox"
									aria-label={`启用 ${item.name}`}
									checked={!item.disabled}
									disabled={busy}
									onChange={() => void handleToggle(item)}
								/>
								<button
									type="button"
									className="studio-item studio-bar-grow"
									data-active={draft.id === item.id ? "true" : undefined}
									onClick={() => {
										setDraft(toDraft(item));
										setNotice(null);
									}}
								>
									<span className="studio-item-meta">
										<span className="studio-item-name">
											{item.name}
											{selectedStoryId &&
											readBoundStoryIds(item.ext).includes(selectedStoryId) ? (
												<span className="studio-badge studio-badge-accent">
													已绑定
												</span>
											) : null}
										</span>
										<span className="studio-item-sub studio-mono">
											/{item.findRegex}/
										</span>
									</span>
								</button>
								<button
									type="button"
									className="studio-btn"
									aria-label={`上移 ${item.name}`}
									disabled={busy || idx === 0}
									onClick={() => void handleMove(idx, -1)}
								>
									↑
								</button>
								<button
									type="button"
									className="studio-btn"
									aria-label={`下移 ${item.name}`}
									disabled={busy || idx === visibleTransforms.length - 1}
									onClick={() => void handleMove(idx, 1)}
								>
									↓
								</button>
							</div>
						))
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="文本变换规则编辑">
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
						{ value: "all", label: "全部规则" },
						{ value: "global", label: "全局规则" },
						{ value: "bound", label: "已绑定当前故事" },
					]}
					onScopeFilterChange={setScopeFilter}
					canBind={activeTransform !== null}
					isBound={
						activeTransform !== null &&
						Boolean(selectedStoryId) &&
						readBoundStoryIds(activeTransform.ext).includes(selectedStoryId)
					}
					busy={busy}
					onBindToStory={() => void handleBindToStory()}
					onUnbindFromStory={() => void handleUnbindFromStory()}
				/>
				<div className="studio-bar">
					<input
						className="studio-input studio-bar-grow"
						aria-label="规则名称"
						placeholder="规则名称"
						value={draft.name}
						onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
					/>
					<StudioDeleteConfirm
						targetId={draft.id}
						targetLabel={draft.name}
						disabled={busy}
						triggerTestId={NEXT_TESTIDS.studioTransformsDeleteBtn}
						confirmTestId={NEXT_TESTIDS.studioTransformsDeleteConfirm}
						cancelTestId={NEXT_TESTIDS.studioTransformsDeleteCancel}
						onConfirm={handleDelete}
					/>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						onClick={() => void handleSave()}
					>
						保存规则
					</button>
				</div>

				<div className="studio-grid">
					<label className="studio-field studio-field-full">
						匹配正则（findRegex，保存时校验语法与 ReDoS）
						<input
							className="studio-input studio-mono"
							value={draft.findRegex}
							onChange={(e) =>
								setDraft((d) => ({ ...d, findRegex: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						替换为（replaceString，支持 {"{{match}}"}）
						<textarea
							className="studio-textarea studio-mono"
							value={draft.replaceString}
							onChange={(e) =>
								setDraft((d) => ({ ...d, replaceString: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						修剪字符串（trimStrings，每行一条）
						<textarea
							className="studio-textarea studio-mono"
							value={draft.trimText}
							onChange={(e) =>
								setDraft((d) => ({ ...d, trimText: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						最小深度（minDepth）
						<input
							type="number"
							min={0}
							className="studio-input"
							value={draft.minDepth}
							onChange={(e) =>
								setDraft((d) => ({ ...d, minDepth: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						最大深度（maxDepth）
						<input
							type="number"
							min={0}
							className="studio-input"
							value={draft.maxDepth}
							onChange={(e) =>
								setDraft((d) => ({ ...d, maxDepth: e.target.value }))
							}
						/>
					</label>
					<div className="studio-bar studio-field-full">
						<label className="studio-check">
							<input
								type="checkbox"
								checked={draft.displayOnly}
								onChange={(e) =>
									setDraft((d) => ({ ...d, displayOnly: e.target.checked }))
								}
							/>
							仅显示视图（displayOnly）
						</label>
						<label className="studio-check">
							<input
								type="checkbox"
								checked={draft.promptOnly}
								onChange={(e) =>
									setDraft((d) => ({ ...d, promptOnly: e.target.checked }))
								}
							/>
							仅发送视图（promptOnly）
						</label>
						<label className="studio-check">
							<input
								type="checkbox"
								checked={draft.disabled}
								onChange={(e) =>
									setDraft((d) => ({ ...d, disabled: e.target.checked }))
								}
							/>
							停用规则
						</label>
					</div>
					<label className="studio-field studio-field-full">
						实时测试样本
						<textarea
							className="studio-textarea"
							value={sampleInput}
							onChange={(e) => setSampleInput(e.target.value)}
						/>
					</label>
					<div className="studio-field studio-field-full">
						<span>实时替换预览（绝不修改原文 I4/I8）</span>
						{preview.error ? (
							<div className="studio-notice studio-notice-err">
								正则错误：{preview.error}
							</div>
						) : (
							<div className="studio-preview" data-testid="transform-preview">
								{preview.output}
							</div>
						)}
					</div>
				</div>
			</section>
		</div>
	);
}
