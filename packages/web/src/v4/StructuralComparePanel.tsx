import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	JsonValue,
	StructuralCompareView,
	StructuralLineDiff,
} from "@dramaticer/protocol";
import { type ReactNode, useState } from "react";
import { api } from "../api";
import "./BranchCompare.css";
import { localizeDisplayValue } from "./memory-localize";
import {
	emitStoryMutated,
	errorText,
	isImeComposing,
	useLoad,
	useToast,
} from "./ui";

function display(value: unknown): string {
	if (value === null || value === undefined) return "无";
	if (typeof value === "string") return String(localizeDisplayValue(value));
	return JSON.stringify(value) ?? String(value);
}

function formatLineSummary(line: StructuralLineDiff["a"]): string {
	if (line === null) return "无";
	const base = `${line.who}想要${line.want}`;
	const obstacle = line.obstacle.trim()
		? `（阻碍：${line.obstacle.trim()}）`
		: "";
	const countdown =
		line.countdown === null ? "" : ` · 倒计时 ${line.countdown} 拍`;
	return `${base}${obstacle}${countdown}`;
}

function CompareRow({
	label,
	a,
	b,
	actions,
	extra,
}: {
	readonly label: string;
	readonly a: string;
	readonly b: string;
	readonly actions?: ReactNode;
	readonly extra?: ReactNode;
}) {
	return (
		<li className="bc-row">
			<span className="bc-label">{label}</span>
			<span className="bc-a">{a}</span>
			<span className="bc-b">{b}</span>
			{actions !== undefined ? (
				<div className="bc-actions">{actions}</div>
			) : null}
			{extra !== undefined ? <div className="bc-actions">{extra}</div> : null}
		</li>
	);
}

/** 两个候选或分支版本的结构化后果对照：状态、剧情线、知情范围；支持就地采用、编辑并锁定（零 LLM）。 */
export function StructuralComparePanel({
	storyId,
	aNodeId,
	bNodeId,
	initialData,
	onApplied,
}: {
	readonly storyId: string;
	readonly aNodeId: string;
	readonly bNodeId: string;
	readonly initialData?: StructuralCompareView | null;
	readonly onApplied?: () => void;
}) {
	const toast = useToast();
	const view = useLoad<StructuralCompareView>(
		() =>
			initialData !== undefined && initialData !== null
				? Promise.resolve(initialData)
				: api.getStructuralCompare(storyId, aNodeId, bNodeId),
		[storyId, aNodeId, bNodeId, initialData],
	);
	const data = initialData ?? view.data;
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [editingKey, setEditingKey] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [appliedLabels, setAppliedLabels] = useState<ReadonlySet<string>>(
		() => new Set(),
	);

	const runQuickAction = async (
		rowKey: string,
		work: () => Promise<unknown>,
		successText: string,
	) => {
		setBusyKey(rowKey);
		try {
			await work();
			setAppliedLabels((prev) => new Set(prev).add(rowKey));
			toast(successText);
			if (initialData === undefined || initialData === null) {
				view.reload();
			}
			onApplied?.();
			emitStoryMutated(storyId);
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		} finally {
			setBusyKey(null);
		}
	};

	if (view.error !== null && data === null) {
		return (
			<div className="bc-panel bc-error" role="alert">
				<span>{errorText(view.error)}</span>
				<button type="button" className="btn ghost sm" onClick={view.reload}>
					重试
				</button>
			</div>
		);
	}
	if (data === null) return <p className="v4empty">正在对照两个版本…</p>;

	const empty =
		data.state.length === 0 &&
		data.lines.length === 0 &&
		data.secrets.length === 0;
	return (
		<div className="bc-panel">
			<p className="bc-scope">
				只列两支既有事实的差异，可直接将任一候选或自定义取值写入台账并锁定。
				{data.ancestor === null
					? " 两支没有共同祖先。"
					: ` 共同祖先：第 ${data.ancestor.floorNo ?? "?"} 楼。`}
				{` 左：第 ${data.a.floorNo ?? "?"} 楼 · 右：第 ${data.b.floorNo ?? "?"} 楼。`}
			</p>
			{empty ? (
				<p className="v4empty">两个版本的结构化事实没有差异。</p>
			) : (
				<>
					{data.state.length === 0 ? null : (
						<section aria-label="状态差异">
							<h4>状态 · {data.state.length}</h4>
							<ul className="bc-list">
								{data.state.map((diff) => {
									const rowKey = `state:${diff.path.join("/")}`;
									const isBusy = busyKey === rowKey;
									const isEditing = editingKey === rowKey;
									return (
										<CompareRow
											key={diff.path.join("/")}
											label={diff.label}
											a={display(diff.a)}
											b={display(diff.b)}
											actions={
												<>
													<button
														type="button"
														className="btn ghost sm"
														disabled={isBusy}
														onClick={() =>
															void runQuickAction(
																rowKey,
																() =>
																	api.updateMemoryState(storyId, {
																		path: diff.path,
																		value: (diff.a ?? null) as JsonValue | null,
																	}),
																`已采用左版「${diff.label}」并锁定`,
															)
														}
													>
														用左版并锁定
													</button>
													<button
														type="button"
														className="btn ghost sm"
														disabled={isBusy}
														onClick={() =>
															void runQuickAction(
																rowKey,
																() =>
																	api.updateMemoryState(storyId, {
																		path: diff.path,
																		value: (diff.b ?? null) as JsonValue | null,
																	}),
																`已采用右版「${diff.label}」并锁定`,
															)
														}
													>
														用右版并锁定
													</button>
													<button
														type="button"
														className="btn ghost sm"
														disabled={isBusy}
														aria-expanded={isEditing}
														onClick={() => {
															setEditingKey(isEditing ? null : rowKey);
															setDraft(
																display(
																	diff.a !== null && diff.a !== undefined
																		? diff.a
																		: diff.b,
																),
															);
														}}
													>
														就地改值
													</button>
													{appliedLabels.has(rowKey) ? (
														<span className="pill gold">已应用</span>
													) : null}
												</>
											}
											extra={
												isEditing ? (
													<form
														className="bc-inline-form"
														onSubmit={(event) => {
															event.preventDefault();
															const sample = diff.a ?? diff.b;
															const parsed = parseLocalizedLedgerValue(
																draft,
																diff.path,
																sample,
															) as JsonValue;
															void runQuickAction(
																rowKey,
																() =>
																	api.updateMemoryState(storyId, {
																		path: diff.path,
																		value: parsed,
																	}),
																`已更新「${diff.label}」并锁定`,
															).then((ok) => {
																if (ok) setEditingKey(null);
															});
														}}
													>
														<input
															type="text"
															className="v4in"
															aria-label={`自定义 ${diff.label}`}
															value={draft}
															disabled={isBusy}
															onChange={(event) => setDraft(event.target.value)}
															onKeyDown={(event) => {
																if (isImeComposing(event)) return;
																if (event.key === "Escape") {
																	event.preventDefault();
																	setEditingKey(null);
																}
															}}
														/>
														<button
															type="submit"
															className="btn gold sm"
															disabled={isBusy}
														>
															保存并锁定
														</button>
													</form>
												) : undefined
											}
										/>
									);
								})}
							</ul>
						</section>
					)}
					{data.lines.length === 0 ? null : (
						<section aria-label="剧情线差异">
							<h4>剧情线 · {data.lines.length}</h4>
							<ul className="bc-list">
								{data.lines.map((diff) => {
									const rowKey = `line:${diff.id}`;
									const isBusy = busyKey === rowKey;
									return (
										<CompareRow
											key={diff.id}
											label={diff.id}
											a={formatLineSummary(diff.a)}
											b={formatLineSummary(diff.b)}
											actions={
												<>
													{diff.a !== null ? (
														<button
															type="button"
															className="btn ghost sm"
															disabled={isBusy}
															onClick={() => {
																if (diff.a === null) return;
																const line = diff.a;
																void runQuickAction(
																	rowKey,
																	() =>
																		api.editDirectorLine(storyId, {
																			id: diff.id,
																			line,
																			locked: true,
																		}),
																	`已采用左版剧情线「${diff.id}」并锁定`,
																);
															}}
														>
															用左版并锁定
														</button>
													) : null}
													{diff.b !== null ? (
														<button
															type="button"
															className="btn ghost sm"
															disabled={isBusy}
															onClick={() => {
																if (diff.b === null) return;
																const line = diff.b;
																void runQuickAction(
																	rowKey,
																	() =>
																		api.editDirectorLine(storyId, {
																			id: diff.id,
																			line,
																			locked: true,
																		}),
																	`已采用右版剧情线「${diff.id}」并锁定`,
																);
															}}
														>
															用右版并锁定
														</button>
													) : null}
													{appliedLabels.has(rowKey) ? (
														<span className="pill gold">已应用</span>
													) : null}
												</>
											}
										/>
									);
								})}
							</ul>
						</section>
					)}
					{data.secrets.length === 0 ? null : (
						<section aria-label="知情范围差异">
							<h4>知情 · {data.secrets.length}</h4>
							<ul className="bc-list">
								{data.secrets.map((diff) => {
									const rowKey = `secret:${diff.id}`;
									const isBusy = busyKey === rowKey;
									return (
										<CompareRow
											key={diff.id}
											label={diff.text}
											a={diff.a === null ? "无" : diff.a.join("、") || "未列"}
											b={diff.b === null ? "无" : diff.b.join("、") || "未列"}
											actions={
												<>
													{diff.a !== null ? (
														<button
															type="button"
															className="btn ghost sm"
															disabled={isBusy}
															onClick={() => {
																if (diff.a === null) return;
																const knowers = diff.a;
																void runQuickAction(
																	rowKey,
																	() =>
																		api.updateKnowledge(storyId, {
																			secretId: diff.id,
																			knowers,
																			locked: true,
																		}),
																	"已采用左版知情名单并锁定",
																);
															}}
														>
															用左版知情并锁定
														</button>
													) : null}
													{diff.b !== null ? (
														<button
															type="button"
															className="btn ghost sm"
															disabled={isBusy}
															onClick={() => {
																if (diff.b === null) return;
																const knowers = diff.b;
																void runQuickAction(
																	rowKey,
																	() =>
																		api.updateKnowledge(storyId, {
																			secretId: diff.id,
																			knowers,
																			locked: true,
																		}),
																	"已采用右版知情名单并锁定",
																);
															}}
														>
															用右版知情并锁定
														</button>
													) : null}
													{appliedLabels.has(rowKey) ? (
														<span className="pill gold">已应用</span>
													) : null}
												</>
											}
										/>
									);
								})}
							</ul>
						</section>
					)}
				</>
			)}
		</div>
	);
}

export default StructuralComparePanel;
