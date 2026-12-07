import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { LedgerBoundsPanel } from "./LedgerBoundsPanel";
import {
	localizeDisplayValue,
	localizeFieldName,
	localizeMemoryParagraph,
	localizeOwnerPath,
	localizeSegmentName,
	localizeStatementLine,
} from "./memory-localize";
import {
	type MemoryView,
	type ProblemRenderer,
	SECRET_ACQUISITION_LABELS,
	type Secret,
	type SecretAcquisition,
	type StateItem,
	type WriteMemoryFn,
	playFloorPath,
} from "./memory-types";
import { Editable, TLink, isImeComposing, showValue, useToast } from "./ui";

const ACQUISITION_OPTIONS: readonly {
	readonly value: "" | SecretAcquisition;
	readonly label: string;
}[] = [
	{ value: "", label: "不标注" },
	{ value: "direct", label: SECRET_ACQUISITION_LABELS.direct },
	{ value: "witnessed", label: SECRET_ACQUISITION_LABELS.witnessed },
	{ value: "hearsay", label: SECRET_ACQUISITION_LABELS.hearsay },
	{ value: "inferred", label: SECRET_ACQUISITION_LABELS.inferred },
];

const DEFAULT_CHAPTER_FLOOR_SPAN = 20;

/** 按关键词过滤状态表条目（适配百楼长跑）。 */
export function filterMemoryStateItems(
	items: readonly StateItem[],
	query: string,
): readonly StateItem[] {
	const needle = query.trim().toLowerCase();
	if (needle === "") return items;
	return items.filter((item) => {
		const ownerText =
			item.ownerLabel !== undefined
				? item.ownerLabel
						.split(" · ")
						.map((part) => localizeSegmentName(part))
						.join(" · ")
				: localizeOwnerPath(item.path);
		const fieldText = localizeFieldName(item.itemLabel ?? item.item);
		const valueText = showValue(
			item.valueLabel !== undefined
				? localizeDisplayValue(item.valueLabel)
				: localizeDisplayValue(item.value),
		);
		const hay = [
			ownerText,
			item.owner,
			fieldText,
			item.item,
			valueText,
			showValue(item.value),
			`第 ${item.floorNo} 楼`,
			`f${item.floorNo}`,
		]
			.join(" ")
			.toLowerCase();
		return hay.includes(needle);
	});
}

export interface TimelineSceneEntry {
	readonly scene: MemoryView["timeline"][number];
	readonly startFloorNo: number | null;
	readonly endFloorNo: number | null;
}

export interface TimelineChapterGroup {
	readonly chapterNo: number;
	readonly startFloorNo: number | null;
	readonly endFloorNo: number | null;
	readonly totalFloors: number;
	readonly scenes: readonly TimelineSceneEntry[];
}

/** 将时间线场次按章节分组，并为每场补齐起止楼层号。 */
export function groupTimelineChapters(
	timeline: MemoryView["timeline"],
): readonly TimelineChapterGroup[] {
	if (timeline.length === 0) return [];
	let cursorFloor = 0;
	const entries: TimelineSceneEntry[] = timeline.map((scene) => {
		const hasExplicitStart =
			typeof scene.startFloorNo === "number" && scene.startFloorNo > 0;
		const hasExplicitEnd =
			typeof scene.endFloorNo === "number" && scene.endFloorNo > 0;
		const span = Math.max(1, scene.floors);
		const startFloorNo = hasExplicitStart
			? (scene.startFloorNo as number)
			: cursorFloor + 1;
		const endFloorNo = hasExplicitEnd
			? (scene.endFloorNo as number)
			: startFloorNo + span - 1;
		cursorFloor = Math.max(cursorFloor, endFloorNo);
		return { scene, startFloorNo, endFloorNo };
	});

	const distinctExplicitChapters = new Set(
		timeline
			.map((scene) => scene.chapterNo)
			.filter((n): n is number => typeof n === "number" && n >= 1),
	);
	const useExplicitChapters = distinctExplicitChapters.size > 1;

	const groups: {
		chapterNo: number;
		totalFloors: number;
		scenes: TimelineSceneEntry[];
	}[] = [];

	if (useExplicitChapters) {
		for (const entry of entries) {
			const chapterNo =
				typeof entry.scene.chapterNo === "number" && entry.scene.chapterNo >= 1
					? entry.scene.chapterNo
					: (groups.at(-1)?.chapterNo ?? 1);
			const last = groups.at(-1);
			if (last !== undefined && last.chapterNo === chapterNo) {
				last.scenes.push(entry);
				last.totalFloors += entry.scene.floors;
			} else {
				groups.push({
					chapterNo,
					totalFloors: entry.scene.floors,
					scenes: [entry],
				});
			}
		}
	} else {
		let chapterNo = 1;
		let current: {
			chapterNo: number;
			totalFloors: number;
			scenes: TimelineSceneEntry[];
		} | null = null;
		for (const entry of entries) {
			if (current === null) {
				current = {
					chapterNo,
					totalFloors: entry.scene.floors,
					scenes: [entry],
				};
				groups.push(current);
				continue;
			}
			if (current.totalFloors >= DEFAULT_CHAPTER_FLOOR_SPAN) {
				chapterNo += 1;
				current = {
					chapterNo,
					totalFloors: entry.scene.floors,
					scenes: [entry],
				};
				groups.push(current);
			} else {
				current.scenes.push(entry);
				current.totalFloors += entry.scene.floors;
			}
		}
	}

	return groups.map((group) => {
		const first = group.scenes[0];
		const last = group.scenes.at(-1);
		return {
			chapterNo: group.chapterNo,
			startFloorNo: first?.startFloorNo ?? null,
			endFloorNo: last?.endFloorNo ?? null,
			totalFloors: group.totalFloors,
			scenes: group.scenes,
		};
	});
}

function formatFloorSpanLabel(
	startFloorNo: number | null,
	endFloorNo: number | null,
): string {
	if (startFloorNo === null && endFloorNo === null) return "";
	if (startFloorNo === endFloorNo || endFloorNo === null) {
		return `第 ${startFloorNo} 楼`;
	}
	if (startFloorNo === null) return `第 ${endFloorNo} 楼`;
	return `第 ${startFloorNo}–${endFloorNo} 楼`;
}

/** 格式化单章回顾文本，供玩家一键复制到剪贴板。 */
export function formatChapterRecap(chapter: TimelineChapterGroup): string {
	const range = formatFloorSpanLabel(chapter.startFloorNo, chapter.endFloorNo);
	const headMeta = [range, `${chapter.scenes.length} 场`]
		.filter((part) => part.length > 0)
		.join(" · ");
	const lines: string[] = [
		`## 第 ${chapter.chapterNo} 章${headMeta ? `（${headMeta}）` : ""}`,
	];
	for (const entry of chapter.scenes) {
		const sceneRange = formatFloorSpanLabel(
			entry.startFloorNo,
			entry.endFloorNo,
		);
		lines.push(
			"",
			`### ${entry.scene.title}${sceneRange ? `（${sceneRange}）` : ""}`,
		);
		if (entry.scene.present.length > 0) {
			lines.push(`在场：${entry.scene.present.join("、")}`);
		}
		if (entry.scene.summary.trim().length > 0) {
			lines.push(entry.scene.summary.trim());
		}
		for (const change of entry.scene.changes) {
			lines.push(`- ${localizeMemoryParagraph(change)}`);
		}
	}
	return lines.join("\n");
}

async function copyPlainText(text: string): Promise<boolean> {
	if (
		typeof navigator !== "undefined" &&
		navigator.clipboard !== undefined &&
		typeof navigator.clipboard.writeText === "function"
	) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			// 回退到临时 textarea 复制
		}
	}
	if (typeof document === "undefined") return false;
	const el = document.createElement("textarea");
	el.value = text;
	el.setAttribute("readonly", "");
	el.style.position = "fixed";
	el.style.opacity = "0";
	document.body.appendChild(el);
	el.select();
	try {
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		document.body.removeChild(el);
	}
}

function FloorLink({
	storyId,
	floorNo,
	label,
	stopPropagation = false,
}: {
	readonly storyId?: string;
	readonly floorNo: number | null;
	readonly label: string;
	readonly stopPropagation?: boolean;
}) {
	if (
		storyId !== undefined &&
		storyId.length > 0 &&
		floorNo !== null &&
		floorNo > 0
	) {
		return (
			<TLink
				className="mem-floor-link"
				to={playFloorPath(storyId, floorNo)}
				title={`跳转到正文第 ${floorNo} 楼`}
				onClick={
					stopPropagation ? (event) => event.stopPropagation() : undefined
				}
			>
				{label}
			</TLink>
		);
	}
	return <span>{label}</span>;
}

export function MemoryStateTab({
	storyId,
	data,
	focus,
	fieldErrorKey,
	onWrite,
	problem,
}: {
	readonly storyId?: string;
	readonly data: MemoryView;
	readonly focus: string | null;
	readonly fieldErrorKey: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const [history, setHistory] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const filteredState = useMemo(
		() => filterMemoryStateItems(data.state, query),
		[data.state, query],
	);
	const suggestedNumericPaths = useMemo(() => {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const item of data.state) {
			if (typeof item.value !== "number" || !Number.isFinite(item.value)) {
				continue;
			}
			const full = item.path.join(".");
			if (full.length > 0 && !seen.has(full)) {
				seen.add(full);
				out.push(full);
			}
			if (item.path.length >= 2) {
				const last = item.path[item.path.length - 1] ?? "";
				const wildcard = `${item.path.slice(0, -2).concat("*", last).join(".")}`;
				if (wildcard.length > 0 && !seen.has(wildcard)) {
					seen.add(wildcard);
					out.push(wildcard);
				}
			}
		}
		return out;
	}, [data.state]);
	const situationLines =
		data.situation === null
			? []
			: data.situation.text
					.replace(/^此刻局面：\r?\n?/, "")
					.split(/\r?\n+/)
					.map((line) => line.replace(/^[-•]\s*/, "").trim())
					.filter((line) => line.length > 0);
	return (
		<>
			{data.situation !== null ? (
				<section className="situation" aria-label="此刻局面">
					{situationLines.length === 0 ? (
						<p className="muted">暂无局面摘要。</p>
					) : (
						<ul className="situation-list">
							{situationLines.map((line, index) => {
								const localized = localizeStatementLine(line);
								const sep = localized.search(/[：:]/);
								return sep > 0 ? (
									<li key={`${index}-${line.slice(0, 8)}`}>
										<span className="situation-k">
											{localized.slice(0, sep)}
										</span>
										<span className="situation-v">
											{localized.slice(sep + 1).trim()}
										</span>
									</li>
								) : (
									<li key={`${index}-${line.slice(0, 8)}`}>{localized}</li>
								);
							})}
						</ul>
					)}
				</section>
			) : null}
			{data.state.length > 0 ? (
				<search className="mem-between mem-mb" aria-label="筛选状态">
					<input
						type="search"
						className="v4in mem-grow"
						aria-label="筛选状态"
						placeholder={`搜索 ${data.state.length} 条状态（人物、项目或当前值）…`}
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<span className="muted num mem-xs mem-nowrap">
						{filteredState.length === data.state.length
							? `共 ${data.state.length} 项`
							: `${filteredState.length} / ${data.state.length} 项`}
					</span>
					{query.trim() !== "" ? (
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setQuery("")}
						>
							清空
						</button>
					) : null}
				</search>
			) : null}
			<div className="tblwrap">
				<table className="tbl tbl-ledger tbl-state">
					<thead>
						<tr>
							<th scope="col">谁 / 什么</th>
							<th scope="col">项目</th>
							<th scope="col">现在</th>
							<th scope="col">最后变化</th>
						</tr>
					</thead>
					<tbody>
						{filteredState.map((item) => (
							<Fragment key={item.target}>
								<tr
									className={focus === item.target ? "is-focus" : undefined}
									data-focus={item.target}
								>
									<td>
										{item.ownerLabel !== undefined
											? item.ownerLabel
													.split(" · ")
													.map((part) => localizeSegmentName(part))
													.join(" · ")
											: localizeOwnerPath(item.path)}
									</td>
									<td>{localizeFieldName(item.itemLabel ?? item.item)}</td>
									<Editable
										as="td"
										value={showValue(
											item.valueLabel !== undefined
												? localizeDisplayValue(item.valueLabel)
												: localizeDisplayValue(item.value),
										)}
										onCommit={(text) =>
											void onWrite(
												item.target,
												"/memory/state",
												{
													path: item.path,
													value: parseLocalizedLedgerValue(
														text,
														item.path,
														item.value,
													),
												},
												{
													path: "/memory/rollback",
													body: { target: item.target, value: item.value },
												},
											)
										}
									/>
									<td className="num" style={{ color: "var(--muted)" }}>
										<FloorLink
											storyId={storyId}
											floorNo={item.floorNo}
											label={`第 ${item.floorNo} 楼`}
										/>{" "}
										<span
											className={`pill ${item.source === "player" ? "gold" : "mute"}`}
											title={
												item.locked
													? "已手动锁定；可展开历史恢复先前取值"
													: undefined
											}
										>
											{item.locked
												? "已锁定"
												: item.source === "player"
													? "你改的"
													: "自动"}
										</span>{" "}
										<button
											type="button"
											className="btn ghost sm"
											disabled={item.history.length === 0}
											aria-expanded={history === item.target}
											onClick={() =>
												setHistory(history === item.target ? null : item.target)
											}
										>
											历史 {item.history.length}
										</button>
									</td>
								</tr>
								{fieldErrorKey === item.target ? (
									<tr>
										<td colSpan={4}>{problem(item.target)}</td>
									</tr>
								) : null}
								{history === item.target ? (
									<tr>
										<td colSpan={4}>
											<div className="hist">
												{item.history.map((version, index) => (
													// biome-ignore lint/suspicious/noArrayIndexKey: 历史按顺序排列
													<span key={index}>
														<FloorLink
															storyId={storyId}
															floorNo={version.floorNo}
															label={`第 ${version.floorNo} 楼`}
														/>{" "}
														· {version.source === "player" ? "你" : "自动"} ·{" "}
														{version.value === null
															? "（移除）"
															: showValue(
																	localizeDisplayValue(version.value),
																)}{" "}
														<button
															type="button"
															onClick={() =>
																void onWrite(item.target, "/memory/rollback", {
																	target: item.target,
																	value: version.value,
																})
															}
														>
															回到这一版
														</button>
													</span>
												))}
											</div>
										</td>
									</tr>
								) : null}
							</Fragment>
						))}
					</tbody>
				</table>
				{data.state.length === 0 ? (
					<p className="v4empty">还没有记下状态。</p>
				) : filteredState.length === 0 ? (
					<div className="mem-between mem-mb">
						<span className="muted">没有匹配的状态条目。</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setQuery("")}
						>
							清空筛选
						</button>
					</div>
				) : null}
			</div>
			{storyId !== undefined && storyId.length > 0 ? (
				<LedgerBoundsPanel
					storyId={storyId}
					suggestedPaths={suggestedNumericPaths}
				/>
			) : null}
		</>
	);
}

function splitNameList(text: string): string[] {
	return text
		.split(/[、,，\s]+/)
		.map((name) => name.trim())
		.filter((name) => name !== "");
}

function formatBeliefs(beliefs: Readonly<Record<string, string>>): string {
	return Object.entries(beliefs)
		.map(([actor, belief]) => `${actor}：${belief}`)
		.join("；");
}

function parseBeliefs(
	raw: string,
):
	| { readonly ok: true; readonly value: Record<string, string> }
	| { readonly ok: false; readonly message: string } {
	const trimmed = raw.trim();
	if (trimmed === "") return { ok: true, value: {} };
	const out: Record<string, string> = {};
	for (const part of trimmed.split(/[；;\n]+/)) {
		const item = part.trim();
		if (item === "") continue;
		const sep = item.search(/[：:]/);
		if (sep <= 0) {
			return {
				ok: false,
				message: "请按「角色：误解内容」格式填写（多条用分号隔开）",
			};
		}
		const actor = item.slice(0, sep).trim();
		const belief = item.slice(sep + 1).trim();
		if (actor === "" || belief === "") {
			return {
				ok: false,
				message: "角色名与认知内容都不能为空（例：林雪：以为信已经烧毁）",
			};
		}
		out[actor] = belief;
	}
	return { ok: true, value: out };
}

export function MemorySecretTab({
	storyId,
	data,
	fieldErrorKey,
	onWrite,
	problem,
}: {
	readonly storyId?: string;
	readonly data: MemoryView;
	readonly fieldErrorKey: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const toast = useToast();
	const formId = useId();
	const textInputRef = useRef<HTMLInputElement | null>(null);
	const beliefsInputRef = useRef<HTMLInputElement | null>(null);
	const [adding, setAdding] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [draftText, setDraftText] = useState("");
	const [draftKnowers, setDraftKnowers] = useState("");
	const [draftBeliefs, setDraftBeliefs] = useState("");
	const [draftUnlockWhen, setDraftUnlockWhen] = useState("");
	const [draftAcquisition, setDraftAcquisition] = useState<
		"" | SecretAcquisition
	>("");
	const [validationError, setValidationError] = useState<{
		readonly field: "text" | "beliefs";
		readonly message: string;
	} | null>(null);

	const characterNames = useMemo(
		() =>
			data.pages
				.filter((page) => page.kind === "character" || page.kind === "人物")
				.map((page) => page.name)
				.slice(0, 10),
		[data.pages],
	);

	const toggleDraftKnower = (name: string) => {
		const current = splitNameList(draftKnowers);
		const next = current.includes(name)
			? current.filter((item) => item !== name)
			: [...current, name];
		setDraftKnowers(next.join("、"));
	};

	const resetForm = () => {
		setDraftText("");
		setDraftKnowers("");
		setDraftBeliefs("");
		setDraftUnlockWhen("");
		setDraftAcquisition("");
		setValidationError(null);
	};

	const submitNewSecret = async () => {
		const cleanText = draftText.trim();
		if (cleanText === "") {
			setValidationError({
				field: "text",
				message: "请填写秘密事实内容",
			});
			textInputRef.current?.focus();
			return;
		}
		const parsedBeliefs = parseBeliefs(draftBeliefs);
		if (!parsedBeliefs.ok) {
			setValidationError({
				field: "beliefs",
				message: parsedBeliefs.message,
			});
			beliefsInputRef.current?.focus();
			return;
		}
		setValidationError(null);
		setSubmitting(true);
		const targetId = `manual-secret-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
		const value: Record<string, unknown> = {
			text: cleanText,
			knowers: splitNameList(draftKnowers),
			mistakenBeliefs: parsedBeliefs.value,
			unlockWhen: draftUnlockWhen.trim() || null,
			...(draftAcquisition === "" ? {} : { acquisition: draftAcquisition }),
		};
		try {
			const ok = await onWrite(
				"new-secret",
				"/memory/edit",
				{ kind: "secret", target: targetId, value, locked: true },
				{
					path: "/memory/edit",
					body: { kind: "secret", target: targetId, value, disabled: true },
				},
			);
			if (ok !== false) {
				resetForm();
				setAdding(false);
			}
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div className="mem-secret-wrap">
			<div className="mem-between mem-mb">
				<span className="muted num">共 {data.secrets.length} 条秘密</span>
				<button
					type="button"
					className="btn sm"
					aria-expanded={adding}
					onClick={() => {
						setAdding((value) => !value);
						setValidationError(null);
					}}
				>
					{adding ? "收起表单" : "＋ 添加秘密"}
				</button>
			</div>

			{adding ? (
				<form
					className="mem-box mem-secret-form"
					aria-labelledby={`${formId}-title`}
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						void submitNewSecret();
					}}
				>
					<div className="mem-row">
						<strong id={`${formId}-title`}>添加秘密</strong>
						<span className="muted">保存后自动锁定，下一轮起生效</span>
					</div>
					<div className="mem-field">
						<label htmlFor={`${formId}-text`}>
							秘密事实 <span aria-hidden="true">*</span>
						</label>
						<input
							ref={textInputRef}
							id={`${formId}-text`}
							name="text"
							type="text"
							className="v4in"
							required
							placeholder="例：真钥匙一直贴身藏在袖袋里"
							aria-invalid={validationError?.field === "text" || undefined}
							aria-describedby={
								validationError?.field === "text" ? `${formId}-err` : undefined
							}
							value={draftText}
							onChange={(event) => {
								setDraftText(event.target.value);
								if (validationError?.field === "text") {
									setValidationError(null);
								}
							}}
						/>
					</div>
					<div className="mem-field">
						<label htmlFor={`${formId}-knowers`}>仅知情者</label>
						<input
							id={`${formId}-knowers`}
							name="knowers"
							type="text"
							className="v4in"
							placeholder="多个角色用顿号或逗号隔开（留空表示暂无角色知晓）"
							value={draftKnowers}
							onChange={(event) => setDraftKnowers(event.target.value)}
						/>
						{characterNames.length > 0 ? (
							<div className="mem-row">
								{characterNames.map((name) => {
									const picked = splitNameList(draftKnowers).includes(name);
									return (
										<button
											key={name}
											type="button"
											className="chip"
											aria-pressed={picked}
											onClick={() => toggleDraftKnower(name)}
										>
											{name}
										</button>
									);
								})}
							</div>
						) : null}
					</div>
					<fieldset className="mem-acq-group">
						<legend className="mem-xs">获知途径（可选）</legend>
						<div className="mem-row">
							{ACQUISITION_OPTIONS.map((option) => {
								const optId = `${formId}-acq-${option.value || "none"}`;
								return (
									<label
										key={optId}
										htmlFor={optId}
										className="mem-xs mem-acq-opt"
									>
										<input
											id={optId}
											type="radio"
											name={`${formId}-acquisition`}
											value={option.value}
											checked={draftAcquisition === option.value}
											onChange={() => setDraftAcquisition(option.value)}
										/>
										<span>{option.label}</span>
									</label>
								);
							})}
						</div>
					</fieldset>
					<div className="mem-field-row">
						<div className="mem-field">
							<label htmlFor={`${formId}-beliefs`}>
								局部认知 / 误解（可选）
							</label>
							<input
								ref={beliefsInputRef}
								id={`${formId}-beliefs`}
								name="beliefs"
								type="text"
								className="v4in"
								placeholder="例：林雪：以为信已烧毁（多条用分号隔开）"
								aria-invalid={validationError?.field === "beliefs" || undefined}
								aria-describedby={
									validationError?.field === "beliefs"
										? `${formId}-err`
										: undefined
								}
								value={draftBeliefs}
								onChange={(event) => {
									setDraftBeliefs(event.target.value);
									if (validationError?.field === "beliefs") {
										setValidationError(null);
									}
								}}
							/>
						</div>
						<div className="mem-field">
							<label htmlFor={`${formId}-unlock`}>揭开条件（可选）</label>
							<input
								id={`${formId}-unlock`}
								name="unlockWhen"
								type="text"
								className="v4in"
								placeholder="例：当众出示钥匙时"
								value={draftUnlockWhen}
								onChange={(event) => setDraftUnlockWhen(event.target.value)}
							/>
						</div>
					</div>
					{validationError !== null ? (
						<div id={`${formId}-err`} className="v4err" role="alert">
							{validationError.message}
						</div>
					) : null}
					{problem("new-secret")}
					<div className="mem-row">
						<button type="submit" className="btn gold sm" disabled={submitting}>
							{submitting ? "保存中…" : "保存秘密"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								resetForm();
								setAdding(false);
							}}
						>
							取消
						</button>
					</div>
				</form>
			) : null}

			<div className="tblwrap">
				<table className="tbl tbl-ledger tbl-secret">
					<thead>
						<tr>
							<th scope="col">秘密</th>
							<th scope="col">仅知情者</th>
							<th scope="col">局部认知 / 误解</th>
							<th scope="col">来源</th>
						</tr>
					</thead>
					<tbody>
						{data.secrets.map((secret) => {
							const buildSecretValue = (patch: Partial<Secret> = {}) => {
								const nextAcq =
									patch.acquisition !== undefined
										? patch.acquisition
										: secret.acquisition;
								return {
									text: patch.text ?? secret.text,
									knowers: patch.knowers ?? secret.knowers,
									mistakenBeliefs:
										patch.mistakenBeliefs ?? secret.mistakenBeliefs,
									unlockWhen: patch.unlockWhen ?? secret.unlockWhen,
									...(nextAcq === undefined ? {} : { acquisition: nextAcq }),
								};
							};
							const save = (patch: Partial<Secret>) =>
								onWrite(
									secret.id,
									"/memory/edit",
									{
										kind: "secret",
										target: secret.id,
										value: buildSecretValue(patch),
									},
									{
										path: "/memory/edit",
										body: { kind: "secret", target: secret.id, reset: true },
									},
								);
							return (
								<Fragment key={secret.id}>
									<tr>
										<Editable
											as="td"
											ariaLabel="秘密"
											value={secret.text}
											onCommit={(text) => void save({ text })}
										/>
										<Editable
											as="td"
											ariaLabel="仅知情者"
											value={secret.knowers.join("、")}
											onCommit={(text) =>
												void save({ knowers: splitNameList(text) })
											}
										/>
										<Editable
											as="td"
											ariaLabel="局部认知 / 误解"
											placeholder="例：林雪：以为信已烧毁"
											value={formatBeliefs(secret.mistakenBeliefs)}
											onCommit={(text) => {
												const parsed = parseBeliefs(text);
												if (!parsed.ok) {
													toast(parsed.message);
													return;
												}
												void save({ mistakenBeliefs: parsed.value });
											}}
										/>
										<td className="num" style={{ color: "var(--muted)" }}>
											{secret.floorNo === null ? (
												"你加的"
											) : (
												<FloorLink
													storyId={storyId}
													floorNo={secret.floorNo}
													label={`第 ${secret.floorNo} 楼`}
												/>
											)}{" "}
											{secret.acquisition !== undefined ? (
												<span className="pill mute" title="获知途径">
													{SECRET_ACQUISITION_LABELS[secret.acquisition]}
												</span>
											) : null}{" "}
											{secret.locked ? (
												<span className="pill gold">已锁定</span>
											) : null}{" "}
											<button
												type="button"
												className="btn ghost sm"
												onClick={() =>
													void onWrite(
														secret.id,
														"/memory/edit",
														{
															kind: "secret",
															target: secret.id,
															value: buildSecretValue(),
															disabled: true,
														},
														{
															path: "/memory/edit",
															body: {
																kind: "secret",
																target: secret.id,
																disabled: false,
															},
														},
													)
												}
											>
												删掉
											</button>
										</td>
									</tr>
									{fieldErrorKey === secret.id ? (
										<tr>
											<td colSpan={4}>{problem(secret.id)}</td>
										</tr>
									) : null}
								</Fragment>
							);
						})}
					</tbody>
				</table>
				{data.secrets.length === 0 ? (
					<p className="v4empty">还没有只有一部分人知道的事。</p>
				) : null}
			</div>
		</div>
	);
}

export function MemoryTimelineTab({
	storyId,
	data,
	focus,
	onWrite,
	problem,
}: {
	readonly storyId?: string;
	readonly data: MemoryView;
	readonly focus: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const toast = useToast();
	const chapters = useMemo(
		() => groupTimelineChapters(data.timeline),
		[data.timeline],
	);
	const allSceneIds = useMemo(
		() => data.timeline.map((scene) => scene.id),
		[data.timeline],
	);
	const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => {
		const initial = new Set<string>();
		const latest = data.timeline.at(-1)?.id;
		if (latest !== undefined) initial.add(latest);
		if (focus !== null) initial.add(focus);
		return initial;
	});

	useEffect(() => {
		if (focus === null) return;
		setOpenIds((prev) => {
			if (prev.has(focus)) return prev;
			const next = new Set(prev);
			next.add(focus);
			return next;
		});
	}, [focus]);

	const allOpen =
		allSceneIds.length > 0 && allSceneIds.every((id) => openIds.has(id));

	const toggleAllScenes = () => {
		if (allOpen) {
			setOpenIds(new Set());
		} else {
			setOpenIds(new Set(allSceneIds));
		}
	};

	const syncSceneOpen = (sceneId: string, isOpen: boolean) => {
		setOpenIds((prev) => {
			if (prev.has(sceneId) === isOpen) return prev;
			const next = new Set(prev);
			if (isOpen) next.add(sceneId);
			else next.delete(sceneId);
			return next;
		});
	};

	const handleCopyChapter = async (chapter: TimelineChapterGroup) => {
		const ok = await copyPlainText(formatChapterRecap(chapter));
		toast(
			ok ? `已复制第 ${chapter.chapterNo} 章回顾` : "复制失败，请手动选中复制",
		);
	};

	if (data.timeline.length === 0) {
		return (
			<div className="spine">
				<p className="v4empty">暂无内容</p>
			</div>
		);
	}

	return (
		<div className="mem-timeline-wrap">
			<div className="mem-between mem-mb">
				<span className="muted num">
					共 {chapters.length} 章 · {data.timeline.length} 场
				</span>
				<button
					type="button"
					className="btn ghost sm"
					aria-expanded={allOpen}
					onClick={toggleAllScenes}
				>
					{allOpen ? "全部收起" : "全部展开"}
				</button>
			</div>

			{chapters.map((chapter) => {
				const chapterRange = formatFloorSpanLabel(
					chapter.startFloorNo,
					chapter.endFloorNo,
				);
				const headingId = `mem-chapter-${chapter.chapterNo}`;
				return (
					<section
						key={chapter.chapterNo}
						className="mem-chapter-group"
						aria-labelledby={headingId}
					>
						<div className="mem-between mem-chapter-head">
							<div className="mem-row mem-h3">
								<h3 id={headingId}>第 {chapter.chapterNo} 章</h3>
								<span className="muted num">
									{chapterRange ? (
										<>
											<FloorLink
												storyId={storyId}
												floorNo={chapter.startFloorNo}
												label={chapterRange}
											/>{" "}
											·{" "}
										</>
									) : null}
									{chapter.scenes.length} 场
								</span>
							</div>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => void handleCopyChapter(chapter)}
							>
								复制章节回顾
							</button>
						</div>
						<div className="spine">
							{chapter.scenes.map(({ scene, startFloorNo, endFloorNo }) => {
								const rangeLabel = formatFloorSpanLabel(
									startFloorNo,
									endFloorNo,
								);
								const jumpFloor = startFloorNo ?? endFloorNo;
								return (
									<details
										key={scene.id}
										open={openIds.has(scene.id)}
										className={focus === scene.id ? "is-focus" : undefined}
										data-focus={scene.id}
										onToggle={(event) =>
											syncSceneOpen(scene.id, event.currentTarget.open)
										}
									>
										<summary>
											{scene.title}
											<small>
												{rangeLabel ? (
													<>
														<FloorLink
															storyId={storyId}
															floorNo={jumpFloor}
															label={rangeLabel}
															stopPropagation
														/>{" "}
														·{" "}
													</>
												) : null}
												共 {scene.floors} 楼
												{scene.present.length > 0
													? ` · ${scene.present.join("、")}`
													: ""}
												{scene.locked ? " · 已锁定" : ""}
											</small>
										</summary>
										<Editable
											className="sum"
											value={scene.summary}
											onCommit={(text) =>
												void onWrite(
													scene.id,
													"/memory/edit",
													{
														kind: "summary",
														target: scene.id,
														value: { text },
													},
													{
														path: "/memory/edit",
														body: {
															kind: "summary",
															target: scene.id,
															reset: true,
														},
													},
												)
											}
										/>
										{problem(scene.id)}
										<ul>
											{scene.changes.map((change) => (
												<li key={change}>
													<b>◆</b>
													{localizeMemoryParagraph(change)}
												</li>
											))}
										</ul>
									</details>
								);
							})}
						</div>
					</section>
				);
			})}
		</div>
	);
}

export function MemoryRulesTab({
	data,
	focus,
	onWrite,
	problem,
}: {
	readonly data: MemoryView;
	readonly focus: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const [rule, setRule] = useState("");
	return (
		<div>
			<div className="rows">
				{data.prefs.map((pref) => (
					<Fragment key={pref.id}>
						<div
							className={focus === pref.id ? "is-focus" : undefined}
							data-focus={pref.id}
							style={pref.disabled ? { opacity: 0.5 } : undefined}
						>
							<Editable
								as="span"
								value={pref.text}
								onCommit={(text) =>
									void onWrite(
										pref.id,
										"/memory/prefs",
										{ id: pref.id, text },
										{
											path: "/memory/prefs",
											body: {
												id: pref.id,
												text: pref.text,
												disabled: pref.disabled,
											},
										},
									)
								}
							/>
							<span>
								{pref.origin}{" "}
								{pref.locked ? <span className="pill gold">已锁定</span> : null}{" "}
								<button
									type="button"
									className="btn ghost sm"
									onClick={() =>
										void onWrite(
											pref.id,
											"/memory/prefs",
											{ id: pref.id, disabled: !pref.disabled },
											{
												path: "/memory/prefs",
												body: { id: pref.id, disabled: pref.disabled },
											},
										)
									}
								>
									{pref.disabled ? "恢复" : "不用了"}
								</button>
							</span>
						</div>
						{problem(pref.id)}
					</Fragment>
				))}
			</div>
			{data.prefs.length === 0 ? (
				<p className="v4empty" style={{ padding: "8px 0 4px" }}>
					还没有创作偏好。你可以在下方添一句固定要求（如文风、称呼、节奏或避雷），或在你重写某楼时勾选记住原因。
				</p>
			) : null}
			{problem("new-rule")}
			<div className="say" style={{ marginTop: 14 }}>
				<textarea
					rows={1}
					value={rule}
					placeholder="加一条偏好（例：保持克制冷峻，避免直接揭示反派动机）"
					onChange={(event) => setRule(event.target.value)}
					onKeyDown={(event) => {
						if (
							event.key === "Enter" &&
							!event.shiftKey &&
							!isImeComposing(event)
						) {
							event.preventDefault();
							const text = rule.trim();
							if (text === "") return;
							void onWrite("new-rule", "/memory/prefs", { text }).then((ok) => {
								if (ok !== false) setRule("");
							});
						}
					}}
				/>
				<button
					type="button"
					className="btn"
					disabled={rule.trim() === ""}
					onClick={() => {
						const text = rule.trim();
						if (text === "") return;
						void onWrite("new-rule", "/memory/prefs", { text }).then((ok) => {
							if (ok !== false) setRule("");
						});
					}}
				>
					加上
				</button>
			</div>
			{data.rejections.length > 0 ? (
				<>
					<div className="label" style={{ marginTop: 22 }}>
						被挡下的自动写入
					</div>
					<div className="rows">
						{data.rejections.map((item) => (
							<div key={item.id}>
								<span>{item.text}</span>
								<span>{item.reason}</span>
							</div>
						))}
					</div>
				</>
			) : null}
		</div>
	);
}
