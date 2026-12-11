import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	EvidenceDetail,
	EvidenceEdit,
	EvidenceRelated,
	EvidenceVersion,
	EvidenceView,
	JsonValue,
} from "@dramaticer/protocol";
import { useEffect, useId, useState } from "react";
import { api } from "../api";
import { localizeDisplayValue } from "./memory-localize";
import {
	TLink,
	emitStoryMutated,
	errorText,
	isImeComposing,
	useHorizontalScrollAffordance,
	useToast,
} from "./ui";
import "./EvidencePanel.css";

function formatValue(value: unknown): string {
	if (value === null) return "无";
	if (typeof value === "string") return String(localizeDisplayValue(value));
	return JSON.stringify(value) ?? String(value);
}

function FloorLink({
	storyId,
	nodeId,
	floorNo,
	context,
}: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly context: string;
}) {
	if (floorNo === null) return <span>楼层未记录</span>;
	return (
		<TLink
			className="evidence-source"
			aria-label={`${context}：第 ${floorNo} 楼`}
			to={`/stories/${encodeURIComponent(storyId)}/play?node=${encodeURIComponent(nodeId)}`}
		>
			第 {floorNo} 楼
		</TLink>
	);
}

function HistoryRow({
	storyId,
	version,
	busy,
	onRestoreVersion,
}: {
	readonly storyId: string;
	readonly version: EvidenceVersion;
	readonly busy: boolean;
	readonly onRestoreVersion: (version: EvidenceVersion) => void;
}) {
	return (
		<li className="evidence-row" data-floor={version.floorNo ?? ""}>
			<div className="evidence-row-head">
				<FloorLink
					storyId={storyId}
					nodeId={version.nodeId}
					floorNo={version.floorNo}
					context="查看变化历史来源"
				/>
				<span data-op={version.op}>{version.op}</span>
				<button
					type="button"
					className="btn ghost sm evidence-inline-btn"
					disabled={busy}
					onClick={() => onRestoreVersion(version)}
				>
					回到这版
				</button>
			</div>
			<p className="evidence-value">{formatValue(version.value)}</p>
			{version.reason === null ? null : (
				<p className="evidence-meta">原因：{version.reason}</p>
			)}
			<p className="evidence-meta">来源：{version.source}</p>
		</li>
	);
}

function RelatedRow({
	storyId,
	related,
}: {
	readonly storyId: string;
	readonly related: EvidenceRelated;
}) {
	return (
		<li className="evidence-row">
			<p>{related.text}</p>
			<FloorLink
				storyId={storyId}
				nodeId={related.nodeId}
				floorNo={related.floorNo}
				context="查看关联事件来源"
			/>
		</li>
	);
}

function EditRow({ edit }: { readonly edit: EvidenceEdit }) {
	return (
		<li className="evidence-row">
			<p>{edit.text}</p>
			<p className="evidence-meta">
				{edit.floorNo === null ? "楼层未记录" : `第 ${edit.floorNo} 楼`}
				{edit.locked ? " · 已锁定" : ""}
			</p>
		</li>
	);
}

function DetailView({
	storyId,
	selected,
	onMutated,
}: {
	readonly storyId: string;
	readonly selected: EvidenceDetail;
	readonly onMutated: () => void;
}) {
	const baseId = useId();
	const toast = useToast();
	const targetKey = selected.path.join("/");
	const stateTarget = JSON.stringify(selected.path);
	const isLocked = selected.edits.some((edit) => edit.locked);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(() => formatValue(selected.current.value));
	const [confirmClear, setConfirmClear] = useState(false);
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换事证条目或值刷新时同步草稿
	useEffect(() => {
		setDraft(formatValue(selected.current.value));
		setEditing(false);
		setConfirmClear(false);
		setActionError(null);
	}, [targetKey, selected.current.value]);

	const runWrite = async (
		work: () => Promise<unknown>,
		successText: string,
	) => {
		setBusy(true);
		setActionError(null);
		try {
			await work();
			toast(successText);
			onMutated();
			emitStoryMutated(storyId);
			return true;
		} catch (error) {
			const msg = errorText(error);
			setActionError(msg);
			toast(msg);
			return false;
		} finally {
			setBusy(false);
		}
	};

	const handleSaveEdit = () => {
		const parsed = parseLocalizedLedgerValue(
			draft,
			selected.path,
			selected.current.value,
		) as JsonValue;
		void runWrite(
			() =>
				api.updateMemoryState(storyId, {
					path: selected.path,
					value: parsed,
				}),
			"已修正并锁定该状态事实",
		).then((ok) => {
			if (ok) setEditing(false);
		});
	};

	return (
		<>
			<section
				className="evidence-section evidence-current-box"
				aria-labelledby={`${baseId}-current-title`}
			>
				<div className="evidence-current-head">
					<div>
						<h3 id={`${baseId}-current-title`}>当前生效值</h3>
						<p className="evidence-value">
							{formatValue(selected.current.value)}
						</p>
						<p className="evidence-meta">
							<FloorLink
								storyId={storyId}
								nodeId={selected.current.nodeId}
								floorNo={selected.current.floorNo}
								context="查看当前生效值来源"
							/>{" "}
							{isLocked ? (
								<span className="pill gold">已锁定</span>
							) : (
								<span className="pill mute">未锁定</span>
							)}
						</p>
					</div>
					<div className="evidence-actions">
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy}
							aria-expanded={editing}
							onClick={() => {
								setDraft(formatValue(selected.current.value));
								setActionError(null);
								setEditing((v) => !v);
							}}
						>
							就地修正
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy}
							aria-pressed={isLocked}
							onClick={() =>
								void runWrite(
									() =>
										isLocked
											? api.updateMemoryState(storyId, {
													path: selected.path,
													locked: false,
												})
											: api.updateMemoryState(storyId, {
													path: selected.path,
													value: selected.current.value,
												}),
									isLocked ? "已解锁，后台可继续更新" : "已锁定当前取值",
								)
							}
						>
							{isLocked ? "解锁" : "锁定"}
						</button>
						{confirmClear ? (
							<>
								<button
									type="button"
									className="btn sm danger-text"
									disabled={busy}
									onClick={() =>
										void runWrite(
											() =>
												api.updateMemoryState(storyId, {
													path: selected.path,
													value: null,
												}),
											"已清除该状态事实",
										).then((ok) => {
											if (ok) setConfirmClear(false);
										})
									}
								>
									确认清除
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={busy}
									onClick={() => setConfirmClear(false)}
								>
									取消
								</button>
							</>
						) : (
							<button
								type="button"
								className="btn ghost sm danger-text"
								disabled={busy}
								onClick={() => setConfirmClear(true)}
							>
								清除
							</button>
						)}
					</div>
				</div>
				{editing ? (
					<form
						className="evidence-edit-form"
						onSubmit={(event) => {
							event.preventDefault();
							handleSaveEdit();
						}}
					>
						<input
							type="text"
							className="v4in"
							aria-label={`修改 ${selected.label}`}
							value={draft}
							disabled={busy}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={(event) => {
								if (isImeComposing(event)) return;
								if (event.key === "Escape") {
									event.preventDefault();
									setEditing(false);
								}
							}}
						/>
						<button type="submit" className="btn gold sm" disabled={busy}>
							保存并锁定
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy}
							onClick={() => setEditing(false)}
						>
							取消
						</button>
					</form>
				) : null}
				{actionError === null ? null : (
					<p className="evidence-row-err" role="alert">
						{actionError}
					</p>
				)}
			</section>

			<section
				className="evidence-section"
				aria-labelledby={`${baseId}-quote-title`}
			>
				<h3 id={`${baseId}-quote-title`}>逐字出处</h3>
				{selected.quote === null ? (
					<p className="evidence-empty">没有逐字出处记录</p>
				) : (
					<figure className="evidence-quote">
						<blockquote>{selected.quote.text}</blockquote>
						<figcaption>
							<FloorLink
								storyId={storyId}
								nodeId={selected.quote.nodeId}
								floorNo={selected.quote.floorNo}
								context="查看逐字出处"
							/>
						</figcaption>
					</figure>
				)}
			</section>

			<section
				className="evidence-section"
				aria-labelledby={`${baseId}-history-title`}
			>
				<h3 id={`${baseId}-history-title`}>变化历史</h3>
				{selected.history.length === 0 ? (
					<p className="evidence-empty">没有变化记录。</p>
				) : (
					<ol className="evidence-list" aria-label="状态变化历史">
						{selected.history.map((version, index) => (
							<HistoryRow
								key={`${version.nodeId}:${version.floorNo}:${index}`}
								storyId={storyId}
								version={version}
								busy={busy}
								onRestoreVersion={(ver) =>
									void runWrite(
										() =>
											api.rollbackMemoryEdit(storyId, {
												target: stateTarget,
												value: ver.value,
											}),
										`已回到第 ${ver.floorNo} 楼取值并锁定`,
									)
								}
							/>
						))}
					</ol>
				)}
			</section>

			<section
				className="evidence-section"
				aria-labelledby={`${baseId}-related-title`}
			>
				<h3 id={`${baseId}-related-title`}>同场关联</h3>
				<p className="evidence-scope">
					关联，非因果。仅列出同一场次中已有文本记录的事件。
				</p>
				{selected.related.length === 0 ? (
					<p className="evidence-empty">没有同场关联记录。</p>
				) : (
					<ul className="evidence-list" aria-label="同场关联事件">
						{selected.related.map((related) => (
							<RelatedRow
								key={related.id}
								storyId={storyId}
								related={related}
							/>
						))}
					</ul>
				)}
			</section>

			{selected.edits.length === 0 ? null : (
				<section
					className="evidence-section"
					aria-labelledby={`${baseId}-edits-title`}
				>
					<h3 id={`${baseId}-edits-title`}>玩家修改</h3>
					<ul className="evidence-list" aria-label="玩家修改记录">
						{selected.edits.map((edit, index) => (
							<EditRow
								key={`${edit.nodeId}:${edit.floorNo}:${index}`}
								edit={edit}
							/>
						))}
					</ul>
				</section>
			)}
		</>
	);
}

/** 一条状态事实的出处、变化与就地纠偏/锁定（零 LLM）。 */
export function EvidencePanel({
	storyId,
	data,
	error,
	loading,
	onReload,
	onSelect,
}: {
	readonly storyId: string;
	readonly data: EvidenceView | null;
	readonly error: string | null;
	readonly loading: boolean;
	readonly onReload: () => void;
	readonly onSelect: (target: string) => void;
}) {
	const panelId = useId();
	const listRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${data?.nodeId ?? ""}:${data?.items.length ?? 0}`,
	);
	const selectedTarget = data?.selected?.path.join("/") ?? null;
	useEffect(() => {
		if (selectedTarget === null) return;
		listRef.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selectedTarget, listRef]);

	if (error !== null) {
		return (
			<div className="evidence-panel evidence-error" role="alert">
				<span>{error}</span>
				<button type="button" className="btn ghost sm" onClick={onReload}>
					重试
				</button>
			</div>
		);
	}
	if (data === null) return <p className="v4empty">正在读取事证…</p>;
	const items = data.items;
	const selected = data.selected;
	return (
		<div className="evidence-panel">
			<p className="evidence-scope">
				核对来源与变化；可直接就地修正、锁定、清除或回退到历史版本。
			</p>
			{items.length === 0 ? (
				<p className="evidence-empty">还没有可核对的状态事实。</p>
			) : (
				<>
					<div
						className="evidence-items"
						role="tablist"
						aria-label="选择状态事实"
						ref={listRef}
					>
						{items.map((item, index) => (
							<button
								type="button"
								role="tab"
								key={item.target}
								id={`${panelId}-item-${index}`}
								aria-selected={item.target === selectedTarget}
								tabIndex={
									item.target === selectedTarget ||
									(selectedTarget === null && index === 0)
										? 0
										: -1
								}
								onClick={() => onSelect(item.target)}
							>
								<span className="evidence-item-label">{item.label}</span>
								<span className="evidence-item-value">
									{formatValue(item.value)}
								</span>
								<span className="evidence-item-floor">
									第 {item.floorNo} 楼
								</span>
							</button>
						))}
					</div>
					{selected === null ? (
						<p className="evidence-empty">
							选择一项状态事实，核对它的出处与变化。
						</p>
					) : (
						<div
							className="evidence-detail"
							role="tabpanel"
							id={`${panelId}-detail`}
							aria-labelledby={`${panelId}-item-${items.findIndex((item) => item.target === selectedTarget)}`}
						>
							<DetailView
								storyId={storyId}
								selected={selected}
								onMutated={onReload}
							/>
						</div>
					)}
				</>
			)}
			{loading ? <span className="evidence-loading">正在更新…</span> : null}
		</div>
	);
}

export default EvidencePanel;
