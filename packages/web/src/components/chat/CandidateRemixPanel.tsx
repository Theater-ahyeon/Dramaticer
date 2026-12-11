import { useEffect, useMemo, useState } from "react";
import {
	type RemixSlotChoice,
	alignRemixParagraphs,
	buildRemixedRaw,
} from "../../lib/floor-edit-prose";

export interface CandidateRemixPanelProps {
	readonly baseRaw: string;
	readonly targetRaw: string;
	readonly targetOrdinal: number;
	readonly busy?: boolean;
	readonly onSaveRemix: (remixedRaw: string) => Promise<void> | void;
}

/**
 * 跨候选「黄金拼稿」混剪面板（0 LLM 成本，严守 I4 新建候选）：
 * 逐段勾选当前版本或候选 #N 的最满意段落，一键拼合成新候选并切换。
 */
export function CandidateRemixPanel({
	baseRaw,
	targetRaw,
	targetOrdinal,
	busy = false,
	onSaveRemix,
}: CandidateRemixPanelProps) {
	const slots = useMemo(
		() => alignRemixParagraphs(baseRaw, targetRaw),
		[baseRaw, targetRaw],
	);
	const [choices, setChoices] = useState<readonly RemixSlotChoice[]>(() =>
		slots.map((slot) => (slot.aText !== null ? "a" : "b")),
	);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		setChoices(slots.map((slot) => (slot.aText !== null ? "a" : "b")));
	}, [slots]);

	const merged = useMemo(
		() => buildRemixedRaw(baseRaw, slots, choices),
		[baseRaw, slots, choices],
	);

	const setSlotChoice = (index: number, next: RemixSlotChoice) => {
		setChoices((prev) => prev.map((v, i) => (i === index ? next : v)));
	};

	const handleSave = async () => {
		if (busy || saving || merged.trim() === "") return;
		setSaving(true);
		try {
			await onSaveRemix(merged);
		} finally {
			setSaving(false);
		}
	};

	if (slots.length === 0) {
		return <p className="v4empty">两版正文均为空，无法混剪。</p>;
	}

	return (
		<div className="remix-wrap" data-testid="candidate-remix-panel">
			<div className="remix-head">
				<span className="muted" style={{ fontSize: 12.5 }}>
					逐段择优拼合（0 模型开销，保存为新候选，不改原楼）
				</span>
				<div className="candidate-head-acts">
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy || saving}
						onClick={() =>
							setChoices(slots.map((s) => (s.aText !== null ? "a" : "b")))
						}
					>
						全选当前版
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy || saving}
						onClick={() =>
							setChoices(slots.map((s) => (s.bText !== null ? "b" : "a")))
						}
					>
						全选候选 #{targetOrdinal}
					</button>
					<button
						type="button"
						className="btn gold sm"
						data-testid="remix-save-btn"
						disabled={busy || saving || merged.trim() === ""}
						onClick={() => void handleSave()}
					>
						{saving ? "合成中…" : "合成并保存为新候选"}
					</button>
				</div>
			</div>
			<div className="remix-list">
				{slots.map((slot) => {
					const pick = choices[slot.index] ?? (slot.aText !== null ? "a" : "b");
					return (
						<div key={slot.index} className="remix-slot">
							<div className="remix-slot-head">
								<span className="label">
									第 {slot.index + 1} 段{slot.same ? " · 两版一致" : ""}
								</span>
								<fieldset
									className="remix-slot-picks"
									aria-label={`第 ${slot.index + 1} 段采用版本`}
								>
									{slot.aText !== null ? (
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={pick === "a"}
											onClick={() => setSlotChoice(slot.index, "a")}
										>
											当前版
										</button>
									) : null}
									{slot.bText !== null ? (
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={pick === "b"}
											onClick={() => setSlotChoice(slot.index, "b")}
										>
											候选 #{targetOrdinal}
										</button>
									) : null}
									{slot.aText !== null && slot.bText !== null && !slot.same ? (
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={pick === "both"}
											onClick={() => setSlotChoice(slot.index, "both")}
										>
											两版都留
										</button>
									) : null}
									<button
										type="button"
										className="btn ghost sm"
										aria-pressed={pick === "skip"}
										onClick={() => setSlotChoice(slot.index, "skip")}
									>
										跳过
									</button>
								</fieldset>
							</div>
							<div className="remix-slot-cols">
								<p
									className={
										pick === "a" || pick === "both"
											? "remix-col is-chosen"
											: "remix-col is-dim"
									}
								>
									{slot.aText ?? "（当前版无此段）"}
								</p>
								<p
									className={
										pick === "b" || pick === "both"
											? "remix-col is-chosen"
											: "remix-col is-dim"
									}
								>
									{slot.bText ?? `（候选 #${targetOrdinal} 无此段）`}
								</p>
							</div>
						</div>
					);
				})}
			</div>
			<div className="remix-preview" aria-label="拼稿结果预览">
				<span className="label">拼稿预览（{merged.length} 字）</span>
				<p>{merged || "（尚未保留任何段落）"}</p>
			</div>
		</div>
	);
}
