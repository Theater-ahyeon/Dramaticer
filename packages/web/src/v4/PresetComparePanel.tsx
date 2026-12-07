import type {
	WritingPresetDetailDto,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { diffPresets } from "./preset-diff";
import type { TextDiffResult } from "./text-diff";

function formatParamValue(value: number | null): string {
	return value === null ? "未设置" : String(value);
}

function TextDiffBlocksView({ diff }: { readonly diff: TextDiffResult }) {
	const [expanded, setExpanded] = useState<ReadonlySet<number>>(
		() => new Set(),
	);
	return (
		<div className="preset-diff-text" aria-label="逐字差异内容">
			{diff.blocks.map((block, idx) => {
				if (block.kind === "collapsed") {
					if (expanded.has(idx)) {
						return block.lines.map((line, lineIdx) => (
							<p
								// biome-ignore lint/suspicious/noArrayIndexKey: 折叠段内行序稳定
								key={`${idx}-e-${lineIdx}`}
								className="diff-line diff-eq"
							>
								{line || "\u00A0"}
							</p>
						));
					}
					return (
						<button
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`fold-${idx}`}
							type="button"
							className="diff-fold-btn"
							onClick={() => setExpanded((prev) => new Set(prev).add(idx))}
						>
							已折叠 {block.count} 行未改内容 · 展开
						</button>
					);
				}
				if (block.kind === "equal") {
					return (
						<p
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`eq-${idx}`}
							className="diff-line diff-eq"
						>
							{block.text || "\u00A0"}
						</p>
					);
				}
				if (block.kind === "del") {
					return (
						<p
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`del-${idx}`}
							className="diff-line"
						>
							<del className="diff-del">{block.text || "\u00A0"}</del>
						</p>
					);
				}
				if (block.kind === "ins") {
					return (
						<p
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`ins-${idx}`}
							className="diff-line"
						>
							<ins className="diff-ins">{block.text || "\u00A0"}</ins>
						</p>
					);
				}
				return (
					<p
						// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
						key={`chg-${idx}`}
						className="diff-line"
					>
						{block.tokens.map((tok, tokIdx) =>
							tok.op === "del" ? (
								<del
									// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
									key={tokIdx}
									className="diff-del"
								>
									{tok.text}
								</del>
							) : tok.op === "ins" ? (
								<ins
									// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
									key={tokIdx}
									className="diff-ins"
								>
									{tok.text}
								</ins>
							) : (
								<span
									// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
									key={tokIdx}
								>
									{tok.text}
								</span>
							),
						)}
					</p>
				);
			})}
		</div>
	);
}

export interface PresetComparePanelProps {
	readonly presets: readonly WritingPresetDto[];
	readonly leftId: string | null;
	readonly rightId: string | null;
	readonly leftDetail: WritingPresetDetailDto | null;
	readonly rightDetail: WritingPresetDetailDto | null;
	readonly onCompareChange: (leftId: string, rightId: string) => void;
}

/** 双预设差异对比面板：采样参数对照与提示词条目增删改字级 diff。 */
export function PresetComparePanel({
	presets,
	leftId,
	rightId,
	leftDetail,
	rightDetail,
	onCompareChange,
}: PresetComparePanelProps) {
	const [showUnchanged, setShowUnchanged] = useState(false);

	const diffResult = useMemo(
		() =>
			leftDetail !== null && rightDetail !== null
				? diffPresets(leftDetail.rawJson, rightDetail.rawJson)
				: null,
		[leftDetail, rightDetail],
	);

	const visiblePromptDiffs =
		diffResult === null
			? []
			: showUnchanged
				? diffResult.promptDiffs
				: diffResult.promptDiffs.filter((item) => item.kind !== "unchanged");

	return (
		<div className="preset-drawer-body" data-testid="preset-compare-panel">
			<div className="preset-compare-pickers">
				<label className="preset-field">
					<span>基准预设（A）</span>
					<select
						aria-label="基准预设（A）"
						value={leftId ?? ""}
						onChange={(event) =>
							onCompareChange(event.target.value, rightId ?? "")
						}
					>
						{presets.map((item) => (
							<option key={item.id} value={item.id}>
								{item.name}
							</option>
						))}
					</select>
				</label>
				<button
					type="button"
					className="btn ghost sm"
					aria-label="互换对比预设"
					disabled={leftId === null || rightId === null}
					onClick={() => {
						if (leftId !== null && rightId !== null) {
							onCompareChange(rightId, leftId);
						}
					}}
				>
					互换
				</button>
				<label className="preset-field">
					<span>对比预设（B）</span>
					<select
						aria-label="对比预设（B）"
						value={rightId ?? ""}
						onChange={(event) =>
							onCompareChange(leftId ?? "", event.target.value)
						}
					>
						{presets.map((item) => (
							<option key={item.id} value={item.id}>
								{item.name}
							</option>
						))}
					</select>
				</label>
			</div>

			{leftId === null || rightId === null ? (
				<p className="muted">请选择两套预设进行对比。</p>
			) : leftDetail === null || rightDetail === null ? (
				<p className="muted">正在读取预设内容…</p>
			) : diffResult !== null ? (
				<>
					<p className="preset-diff-summary">
						{diffResult.hasAnyDiff
							? `参数差异 ${diffResult.stats.changedParams} 项 · 新增 ${diffResult.stats.addedPrompts} · 删除 ${diffResult.stats.removedPrompts} · 修改 ${diffResult.stats.modifiedPrompts} · 未改动 ${diffResult.stats.unchangedPrompts}`
							: "两套预设的采样参数与提示词内容完全一致。"}
					</p>

					<section>
						<h3>采样参数差异</h3>
						<div className="preset-diff-params">
							{diffResult.paramDiffs.map((item) => (
								<div
									key={item.key}
									className={
										item.changed
											? "preset-diff-param changed"
											: "preset-diff-param"
									}
								>
									<span>{item.label}</span>
									<span className="num">
										{formatParamValue(item.leftValue)} →{" "}
										{formatParamValue(item.rightValue)}
									</span>
								</div>
							))}
						</div>
					</section>

					{diffResult.promptDiffs.length > 0 ? (
						<section>
							<div className="preset-prompts-head">
								<h3>提示词条目差异</h3>
								{diffResult.stats.unchangedPrompts > 0 ? (
									<button
										type="button"
										className="btn ghost sm"
										aria-pressed={showUnchanged}
										onClick={() => setShowUnchanged((v) => !v)}
									>
										{showUnchanged
											? "隐藏未改动条目"
											: `显示未改动条目 (${diffResult.stats.unchangedPrompts})`}
									</button>
								) : null}
							</div>
							{visiblePromptDiffs.length === 0 ? (
								<p className="muted">提示词条目无差异。</p>
							) : (
								<ul className="preset-diff-list">
									{visiblePromptDiffs.map((item) => (
										<li
											key={item.matchKey}
											className={`preset-diff-card kind-${item.kind}`}
										>
											<div className="preset-diff-card-head">
												<strong>{item.name}</strong>
												<div className="preset-drawer-head-ops">
													{item.enabledChanged ? (
														<span className="pill mute">
															{item.leftEnabled ? "启用" : "停用"} →{" "}
															{item.rightEnabled ? "启用" : "停用"}
														</span>
													) : null}
													{item.kind === "added" ? (
														<span className="diff-stat-add">新增</span>
													) : item.kind === "removed" ? (
														<span className="diff-stat-del">删除</span>
													) : item.kind === "modified" ? (
														<span className="preset-badge">已修改</span>
													) : (
														<span className="muted">未改动</span>
													)}
												</div>
											</div>
											{item.kind === "added" ? (
												<p className="diff-line">
													<ins className="diff-ins">
														{item.rightContent || "（空）"}
													</ins>
												</p>
											) : item.kind === "removed" ? (
												<p className="diff-line">
													<del className="diff-del">
														{item.leftContent || "（空）"}
													</del>
												</p>
											) : item.contentDiff !== null ? (
												<TextDiffBlocksView diff={item.contentDiff} />
											) : null}
										</li>
									))}
								</ul>
							)}
						</section>
					) : diffResult.fallbackJsonDiff !== null ? (
						<section>
							<h3>JSON 内容差异</h3>
							<TextDiffBlocksView diff={diffResult.fallbackJsonDiff} />
						</section>
					) : null}
				</>
			) : null}
		</div>
	);
}
