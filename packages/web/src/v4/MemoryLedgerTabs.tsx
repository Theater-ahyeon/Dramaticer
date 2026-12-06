import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import { Fragment, useMemo, useState } from "react";
import { LedgerBoundsPanel } from "./LedgerBoundsPanel";
import {
	localizeDisplayValue,
	localizeFieldName,
	localizeMemoryParagraph,
	localizeOwnerPath,
	localizeSegmentName,
	localizeStatementLine,
} from "./memory-localize";
import type {
	MemoryView,
	ProblemRenderer,
	Secret,
	WriteMemoryFn,
} from "./memory-types";
import { Editable, isImeComposing, showValue, useToast } from "./ui";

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
			<div className="tblwrap">
				<table className="tbl tbl-ledger tbl-state">
					<thead>
						<tr>
							<th>谁 / 什么</th>
							<th>项目</th>
							<th>现在</th>
							<th>最后变化</th>
						</tr>
					</thead>
					<tbody>
						{data.state.map((item) => (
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
										第 {item.floorNo} 楼{" "}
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
														第 {version.floorNo} 楼 ·{" "}
														{version.source === "player" ? "你" : "自动"} ·{" "}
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

export function MemorySecretTab({
	data,
	fieldErrorKey,
	onWrite,
	problem,
}: {
	readonly data: MemoryView;
	readonly fieldErrorKey: string | null;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const toast = useToast();
	const formatBeliefs = (beliefs: Readonly<Record<string, string>>) =>
		Object.entries(beliefs)
			.map(([actor, belief]) => `${actor}：${belief}`)
			.join("；");
	const parseBeliefs = (
		raw: string,
	):
		| { readonly ok: true; readonly value: Record<string, string> }
		| { readonly ok: false; readonly message: string } => {
		const trimmed = raw.trim();
		if (trimmed === "") return { ok: true, value: {} };
		const out: Record<string, string> = {};
		for (const part of trimmed.split(/[；;]+/)) {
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
	};
	return (
		<div className="tblwrap">
			<table className="tbl tbl-ledger tbl-secret">
				<thead>
					<tr>
						<th>秘密</th>
						<th>仅知情者</th>
						<th>局部认知 / 误解</th>
						<th>来源</th>
					</tr>
				</thead>
				<tbody>
					{data.secrets.map((secret) => {
						const save = (patch: Partial<Secret>) =>
							onWrite(
								secret.id,
								"/memory/edit",
								{
									kind: "secret",
									target: secret.id,
									value: {
										text: patch.text ?? secret.text,
										knowers: patch.knowers ?? secret.knowers,
										mistakenBeliefs:
											patch.mistakenBeliefs ?? secret.mistakenBeliefs,
										unlockWhen: patch.unlockWhen ?? secret.unlockWhen,
									},
								},
								{
									path: "/memory/edit",
									body: { kind: "secret", target: secret.id, reset: true },
								},
							);
						const names = (text: string) =>
							text
								.split(/[、,，\s]+/)
								.map((name) => name.trim())
								.filter((name) => name !== "");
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
										onCommit={(text) => void save({ knowers: names(text) })}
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
										{secret.floorNo === null
											? "你加的"
											: `第 ${secret.floorNo} 楼`}{" "}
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
														value: {
															text: secret.text,
															knowers: secret.knowers,
															mistakenBeliefs: secret.mistakenBeliefs,
															unlockWhen: secret.unlockWhen,
														},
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
	);
}

export function MemoryTimelineTab({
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
	return (
		<div className="spine">
			{data.timeline.length === 0 ? <p className="v4empty">暂无内容</p> : null}
			{data.timeline.map((scene, index) => (
				<details
					key={scene.id}
					open={focus === scene.id || index === data.timeline.length - 1}
					className={focus === scene.id ? "is-focus" : undefined}
					data-focus={scene.id}
				>
					<summary>
						{scene.title}
						<small>
							{scene.floors} 楼 · {scene.present.join("、")}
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
								{ kind: "summary", target: scene.id, value: { text } },
								{
									path: "/memory/edit",
									body: { kind: "summary", target: scene.id, reset: true },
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
			))}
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
