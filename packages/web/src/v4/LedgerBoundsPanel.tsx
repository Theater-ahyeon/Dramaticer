import type { LedgerNumericBound } from "@dramaticer/protocol";
import { useCallback, useEffect, useId, useState } from "react";
import { api } from "../api";
import { errorText, useToast } from "./ui";

export interface LedgerBoundDraftRow {
	readonly id: string;
	readonly pattern: string;
	readonly min: string;
	readonly max: string;
	readonly maxDeltaPerTurn: string;
}

export interface LedgerBoundTemplate {
	readonly id: string;
	readonly label: string;
	readonly pattern: string;
	readonly min: number;
	readonly max: number;
	readonly maxDeltaPerTurn: number;
}

/** 常见数值台账上下限一键模板。 */
export const LEDGER_BOUND_TEMPLATES: readonly LedgerBoundTemplate[] = [
	{
		id: "affection-zh",
		label: "好感度 0~100，单轮 ±15",
		pattern: "*.好感度",
		min: 0,
		max: 100,
		maxDeltaPerTurn: 15,
	},
	{
		id: "hp-zh",
		label: "生命值 0~100，单轮 ±30",
		pattern: "*.生命值",
		min: 0,
		max: 100,
		maxDeltaPerTurn: 30,
	},
	{
		id: "affection-char",
		label: "角色好感度 0~100，单轮 ±15",
		pattern: "character.*.affection",
		min: 0,
		max: 100,
		maxDeltaPerTurn: 15,
	},
];

let rowSeq = 0;
function nextRowId(): string {
	rowSeq += 1;
	return `bound-row-${rowSeq}`;
}

/** 将服务端规则映射表转为可编辑表单行。 */
export function boundsMapToRows(
	bounds: Readonly<Record<string, LedgerNumericBound>>,
): LedgerBoundDraftRow[] {
	return Object.entries(bounds)
		.sort(([left], [right]) => left.localeCompare(right, "zh-CN"))
		.map(([pattern, bound]) => ({
			id: nextRowId(),
			pattern,
			min: bound.min === undefined ? "" : String(bound.min),
			max: bound.max === undefined ? "" : String(bound.max),
			maxDeltaPerTurn:
				bound.maxDeltaPerTurn === undefined
					? ""
					: String(bound.maxDeltaPerTurn),
		}));
}

function parseOptionalNumber(
	raw: string,
	label: string,
):
	| { readonly ok: true; readonly value: number | undefined }
	| { readonly ok: false; readonly error: string } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return { ok: true, value: undefined };
	const num = Number(trimmed);
	if (!Number.isFinite(num)) {
		return { ok: false, error: `${label}必须是有效数字` };
	}
	return { ok: true, value: num };
}

/** 校验表单行并转换为可提交给 `PUT /api/stories/:id/ledger/bounds` 的规则表。 */
export function validateBoundsRows(
	rows: readonly LedgerBoundDraftRow[],
):
	| { readonly ok: true; readonly bounds: Record<string, LedgerNumericBound> }
	| { readonly ok: false; readonly error: string } {
	const out: Record<string, LedgerNumericBound> = {};
	for (let index = 0; index < rows.length; index += 1) {
		const row = rows[index];
		if (row === undefined) continue;
		const rowLabel = `第 ${index + 1} 条规则`;
		const pattern = row.pattern.trim();
		if (pattern.length === 0) {
			return { ok: false, error: `${rowLabel}的路径模式不能为空` };
		}
		if (pattern.split(".").some((segment) => segment.length === 0)) {
			return {
				ok: false,
				error: `${rowLabel}的路径模式「${pattern}」包含空路径段`,
			};
		}
		if (Object.hasOwn(out, pattern)) {
			return {
				ok: false,
				error: `路径模式「${pattern}」重复，请合并或修改`,
			};
		}
		const minRes = parseOptionalNumber(row.min, `${rowLabel}的最小值`);
		if (!minRes.ok) return minRes;
		const maxRes = parseOptionalNumber(row.max, `${rowLabel}的最大值`);
		if (!maxRes.ok) return maxRes;
		const deltaRes = parseOptionalNumber(
			row.maxDeltaPerTurn,
			`${rowLabel}的单轮最大变化`,
		);
		if (!deltaRes.ok) return deltaRes;
		if (
			minRes.value === undefined &&
			maxRes.value === undefined &&
			deltaRes.value === undefined
		) {
			return {
				ok: false,
				error: `${rowLabel}至少需要填写最小值、最大值或单轮最大变化之一`,
			};
		}
		if (
			minRes.value !== undefined &&
			maxRes.value !== undefined &&
			minRes.value > maxRes.value
		) {
			return {
				ok: false,
				error: `${rowLabel}的最小值（${minRes.value}）不能大于最大值（${maxRes.value}）`,
			};
		}
		if (deltaRes.value !== undefined && deltaRes.value <= 0) {
			return {
				ok: false,
				error: `${rowLabel}的单轮最大变化必须大于 0`,
			};
		}
		out[pattern] = {
			...(minRes.value === undefined ? {} : { min: minRes.value }),
			...(maxRes.value === undefined ? {} : { max: maxRes.value }),
			...(deltaRes.value === undefined
				? {}
				: { maxDeltaPerTurn: deltaRes.value }),
		};
	}
	return { ok: true, bounds: out };
}

/** 序列化规则表单行用于未保存状态（dirty）比对。 */
export function serializeBoundRows(
	rows: readonly LedgerBoundDraftRow[],
): string {
	return JSON.stringify(
		rows.map((row) => [
			row.pattern.trim(),
			row.min.trim(),
			row.max.trim(),
			row.maxDeltaPerTurn.trim(),
		]),
	);
}

/** 数值台账上下限可视化配置面板：读写 `story_kv["ledger.numeric_bounds"]` 0-LLM 护栏。 */
export function LedgerBoundsPanel({
	storyId,
	suggestedPaths = [],
	initialBounds,
}: {
	readonly storyId: string;
	readonly suggestedPaths?: readonly string[];
	readonly initialBounds?: Readonly<Record<string, LedgerNumericBound>>;
}) {
	const toast = useToast();
	const datalistId = useId();
	const [rows, setRows] = useState<readonly LedgerBoundDraftRow[]>(() =>
		initialBounds === undefined ? [] : boundsMapToRows(initialBounds),
	);
	const [savedSnapshot, setSavedSnapshot] = useState<string>(() =>
		serializeBoundRows(
			initialBounds === undefined ? [] : boundsMapToRows(initialBounds),
		),
	);
	const [loading, setLoading] = useState(initialBounds === undefined);
	const [saving, setSaving] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [savedMessage, setSavedMessage] = useState<string | null>(null);

	const dirty = !loading && serializeBoundRows(rows) !== savedSnapshot;

	const loadBounds = useCallback(() => {
		setLoading(true);
		return api
			.getStoryLedgerBounds(storyId)
			.then((res) => {
				const loaded = boundsMapToRows(res.bounds);
				setRows(loaded);
				setSavedSnapshot(serializeBoundRows(loaded));
				setLoadError(null);
			})
			.catch((error: unknown) => {
				setLoadError(errorText(error));
			})
			.finally(() => {
				setLoading(false);
			});
	}, [storyId]);

	useEffect(() => {
		if (initialBounds !== undefined) return;
		setFormError(null);
		setSavedMessage(null);
		void loadBounds();
	}, [loadBounds, initialBounds]);

	const applyTemplate = (template: LedgerBoundTemplate) => {
		setFormError(null);
		setSavedMessage(null);
		setRows((prev) => {
			const existingIndex = prev.findIndex(
				(item) => item.pattern.trim() === template.pattern,
			);
			const nextRow: LedgerBoundDraftRow = {
				id:
					existingIndex >= 0
						? (prev[existingIndex]?.id ?? nextRowId())
						: nextRowId(),
				pattern: template.pattern,
				min: String(template.min),
				max: String(template.max),
				maxDeltaPerTurn: String(template.maxDeltaPerTurn),
			};
			if (existingIndex >= 0) {
				return prev.map((item, idx) =>
					idx === existingIndex ? nextRow : item,
				);
			}
			return [...prev, nextRow];
		});
	};

	const addEmptyRow = () => {
		setFormError(null);
		setSavedMessage(null);
		setRows((prev) => [
			...prev,
			{
				id: nextRowId(),
				pattern: "",
				min: "",
				max: "",
				maxDeltaPerTurn: "",
			},
		]);
	};

	const updateRow = (
		id: string,
		field: "pattern" | "min" | "max" | "maxDeltaPerTurn",
		value: string,
	) => {
		setFormError(null);
		setSavedMessage(null);
		setRows((prev) =>
			prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
		);
	};

	const deleteRow = (id: string) => {
		setFormError(null);
		setSavedMessage(null);
		setRows((prev) => prev.filter((row) => row.id !== id));
	};

	const handleSave = async () => {
		const checked = validateBoundsRows(rows);
		if (!checked.ok) {
			setFormError(checked.error);
			setSavedMessage(null);
			return;
		}
		setSaving(true);
		setFormError(null);
		setSavedMessage(null);
		try {
			const res = await api.updateStoryLedgerBounds(storyId, {
				bounds: checked.bounds,
			});
			const savedRows = boundsMapToRows(res.bounds);
			setRows(savedRows);
			setSavedSnapshot(serializeBoundRows(savedRows));
			const count = Object.keys(res.bounds).length;
			const msg =
				count === 0
					? "已清空全部数值范围规则"
					: `已保存 ${count} 条数值范围规则，立即生效`;
			setSavedMessage(msg);
			toast(msg);
		} catch (error) {
			setFormError(errorText(error));
		} finally {
			setSaving(false);
		}
	};

	return (
		<section
			className="card"
			aria-label="数值范围限制"
			data-testid="ledger-bounds-panel"
			style={{ marginTop: 18, padding: 14, display: "grid", gap: 12 }}
		>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 8,
				}}
			>
				<div>
					<h3 style={{ margin: 0 }}>数值范围限制</h3>
					<p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
						限定自动记录写入的数值上下限与单轮最大变化幅度（支持用{" "}
						<code>*</code> 匹配单段路径，如 <code>*.好感度</code> 或{" "}
						<code>character.*.hp</code>；不影响你的手动修改）。
					</p>
				</div>
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: 6,
					}}
				>
					{dirty ? (
						<span className="pill gold" data-testid="ledger-bounds-dirty">
							有未保存修改
						</span>
					) : null}
					<button
						type="button"
						className="btn ghost sm"
						disabled={saving || loading}
						onClick={addEmptyRow}
					>
						新增规则
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={saving || loading}
						onClick={() => void handleSave()}
					>
						{saving ? "保存中…" : dirty ? "保存规则 *" : "保存规则"}
					</button>
				</div>
			</div>

			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					gap: 6,
				}}
			>
				<span className="muted" style={{ fontSize: 12.5 }}>
					常用模板：
				</span>
				{LEDGER_BOUND_TEMPLATES.map((template) => (
					<button
						key={template.id}
						type="button"
						className="chip"
						disabled={saving || loading}
						onClick={() => applyTemplate(template)}
					>
						+ {template.label}
					</button>
				))}
			</div>

			{loadError !== null ? (
				<div
					className="v4err"
					role="alert"
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 8,
						flexWrap: "wrap",
					}}
				>
					<span>读取数值规则失败：{loadError}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => void loadBounds()}
					>
						重试
					</button>
				</div>
			) : null}

			{formError !== null ? (
				<div className="v4err" role="alert">
					{formError}
				</div>
			) : null}

			{savedMessage !== null ? (
				<output className="muted" style={{ fontSize: 13 }}>
					{savedMessage}
				</output>
			) : null}

			{loading ? (
				<p className="muted" style={{ margin: 0, fontSize: 13 }}>
					正在读取数值范围规则…
				</p>
			) : rows.length === 0 ? (
				<p className="muted" style={{ margin: 0, fontSize: 13 }}>
					尚未配置数值范围规则。可点击上方「常用模板」一键填入，或点「新增规则」自定义。
				</p>
			) : (
				<div className="tblwrap">
					<table className="tbl">
						<thead>
							<tr>
								<th>路径模式</th>
								<th>最小值</th>
								<th>最大值</th>
								<th>单轮最大变化</th>
								<th>操作</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row, index) => (
								<tr key={row.id}>
									<td>
										<input
											type="text"
											className="v4in"
											list={suggestedPaths.length > 0 ? datalistId : undefined}
											aria-label={`第 ${index + 1} 条规则的路径模式`}
											placeholder="例：*.好感度"
											style={{ width: "100%", minWidth: 140 }}
											value={row.pattern}
											disabled={saving}
											onChange={(event) =>
												updateRow(row.id, "pattern", event.target.value)
											}
										/>
									</td>
									<td>
										<input
											type="number"
											step="any"
											className="v4in"
											aria-label={`第 ${index + 1} 条规则的最小值`}
											placeholder="不限"
											style={{ width: 92 }}
											value={row.min}
											disabled={saving}
											onChange={(event) =>
												updateRow(row.id, "min", event.target.value)
											}
										/>
									</td>
									<td>
										<input
											type="number"
											step="any"
											className="v4in"
											aria-label={`第 ${index + 1} 条规则的最大值`}
											placeholder="不限"
											style={{ width: 92 }}
											value={row.max}
											disabled={saving}
											onChange={(event) =>
												updateRow(row.id, "max", event.target.value)
											}
										/>
									</td>
									<td>
										<input
											type="number"
											step="any"
											min="0"
											className="v4in"
											aria-label={`第 ${index + 1} 条规则的单轮最大变化`}
											placeholder="不限"
											style={{ width: 100 }}
											value={row.maxDeltaPerTurn}
											disabled={saving}
											onChange={(event) =>
												updateRow(row.id, "maxDeltaPerTurn", event.target.value)
											}
										/>
									</td>
									<td>
										<button
											type="button"
											className="btn ghost sm danger-text"
											disabled={saving}
											aria-label={`删除第 ${index + 1} 条规则`}
											onClick={() => deleteRow(row.id)}
										>
											删除
										</button>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			{suggestedPaths.length > 0 ? (
				<datalist id={datalistId}>
					{suggestedPaths.map((path) => (
						<option key={path} value={path} />
					))}
				</datalist>
			) : null}
		</section>
	);
}
