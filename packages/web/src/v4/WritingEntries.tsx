import type { WritingEntry, WritingEntryPlacement } from "@dramaticer/core";
import { useState } from "react";
import { api } from "../api";
import { Seg, Sw, sp, useAct, useToast } from "./ui";

const PLACEMENTS: readonly { v: WritingEntryPlacement; label: string }[] = [
	{ v: "before-history", label: "历史前" },
	{ v: "in-history", label: "历史中" },
	{ v: "after-history", label: "历史后" },
];

const ROLES: readonly { v: WritingEntry["role"]; label: string }[] = [
	{ v: "system", label: "系统" },
	{ v: "user", label: "玩家" },
	{ v: "assistant", label: "角色" },
];

function where(entry: WritingEntry): string {
	const place = PLACEMENTS.find((item) => item.v === entry.placement)?.label;
	const role = ROLES.find((item) => item.v === entry.role)?.label;
	return entry.placement === "in-history"
		? `${place} · 倒数第 ${entry.depth} 楼前 · ${role}`
		: `${place} · ${role}`;
}

function entryOriginLabel(entry: WritingEntry): string | null {
	if (entry.id.startsWith("migrated-lore-")) return "来自角色卡";
	if (entry.id === "st-author-note") return "作者注释";
	if (entry.id.startsWith("custom-")) return "自建";
	return null;
}

/** 写作条目：导入预设、角色卡迁入或玩家自建的写作指令，按位置与角色放进上下文。 */
export function WritingEntries({
	storyId,
	entries,
	hasPreset = true,
	onSaved,
}: {
	readonly storyId: string;
	readonly entries: readonly WritingEntry[];
	readonly hasPreset?: boolean;
	readonly onSaved: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [open, setOpen] = useState<string | null>(null);
	const [draft, setDraft] = useState<WritingEntry | null>(null);
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const visible = entries.filter((entry) => entry.scope !== "image_organizer");

	const save = (
		next: readonly WritingEntry[],
		options?: { readonly closeEditor?: boolean; readonly message?: string },
	) =>
		act(
			() =>
				api.call("PUT", sp(storyId, "/writing/entries"), {
					entries: [
						...entries.filter((entry) => entry.scope === "image_organizer"),
						...next,
					],
				}),
			() => {
				if (options?.closeEditor !== false) {
					setOpen(null);
					setDraft(null);
					setConfirmDeleteId(null);
				}
				onSaved();
				if (options?.message !== undefined) toast(options.message);
			},
		);

	const startEdit = (entry: WritingEntry) => {
		setOpen(entry.id);
		setDraft(entry);
		setConfirmDeleteId(null);
	};

	const add = () => {
		const entry: WritingEntry = {
			id: `custom-${Date.now().toString(36)}`,
			name: "新条目",
			content: "",
			role: "system",
			placement: "after-history",
			depth: 0,
			order: visible.length,
			enabled: true,
			scope: "turn",
		};
		setOpen(entry.id);
		setDraft(entry);
	};

	const editing = draft !== null && open === draft.id;
	const isNew = editing && !visible.some((entry) => entry.id === draft.id);

	return (
		<div className="dial entries">
			<div className="entries-head">
				<div>
					<h3>写作条目</h3>
					<p>
						{visible.length === 0
							? "暂无写作条目。导入预设后会出现在这里，也可以手动新建。"
							: hasPreset
								? `共 ${visible.length} 条，启用 ${visible.filter((entry) => entry.enabled).length} 条。受上方「文风包」开关控制。`
								: `共 ${visible.length} 条（来自角色卡或手动新建，未导入预设），启用 ${visible.filter((entry) => entry.enabled).length} 条。`}
					</p>
				</div>
				<button type="button" className="btn sm" onClick={add}>
					新建
				</button>
			</div>
			<ul className="entry-list">
				{[...visible, ...(isNew && draft !== null ? [draft] : [])].map(
					(entry) => (
						<li key={entry.id} data-off={entry.enabled ? undefined : ""}>
							{editing && draft?.id === entry.id ? (
								<form
									className="entry-edit"
									onSubmit={(event) => {
										event.preventDefault();
										const next = isNew
											? [...visible, draft]
											: visible.map((item) =>
													item.id === draft.id ? draft : item,
												);
										void save(next, { message: "写作条目已保存" });
									}}
								>
									<label>
										名字
										<input
											value={draft.name}
											onChange={(event) =>
												setDraft({ ...draft, name: event.target.value })
											}
										/>
									</label>
									<label>
										内容
										<textarea
											rows={5}
											value={draft.content}
											required
											onChange={(event) =>
												setDraft({ ...draft, content: event.target.value })
											}
										/>
									</label>
									<div className="entry-row">
										<Seg<WritingEntryPlacement>
											label="位置"
											value={draft.placement}
											options={PLACEMENTS}
											onChange={(placement) =>
												setDraft({
													...draft,
													placement,
													depth:
														placement === "in-history"
															? Math.max(draft.depth, 1)
															: 0,
												})
											}
										/>
										{draft.placement === "in-history" ? (
											<label className="inline">
												倒数第
												<input
													type="number"
													min={0}
													max={1000}
													value={draft.depth}
													onChange={(event) =>
														setDraft({
															...draft,
															depth: Math.max(
																0,
																Math.trunc(Number(event.target.value) || 0),
															),
														})
													}
												/>
												楼前
											</label>
										) : null}
									</div>
									<Seg<WritingEntry["role"]>
										label="以谁的口吻"
										value={draft.role}
										options={ROLES}
										onChange={(role) => setDraft({ ...draft, role })}
									/>
									<div className="entry-actions">
										<button type="submit" className="btn sm">
											保存
										</button>
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => {
												setOpen(null);
												setDraft(null);
												setConfirmDeleteId(null);
											}}
										>
											取消
										</button>
										{isNew ? null : confirmDeleteId === entry.id ? (
											<>
												<button
													type="button"
													className="btn sm danger-text"
													onClick={() =>
														void save(
															visible.filter((item) => item.id !== entry.id),
															{ message: `已删除「${entry.name}」` },
														)
													}
												>
													确认删除
												</button>
												<button
													type="button"
													className="btn ghost sm"
													onClick={() => setConfirmDeleteId(null)}
												>
													保留
												</button>
											</>
										) : (
											<button
												type="button"
												className="btn ghost sm danger"
												onClick={() => setConfirmDeleteId(entry.id)}
											>
												删除
											</button>
										)}
									</div>
								</form>
							) : (
								<div className="entry-line">
									<button
										type="button"
										className="entry-name"
										onClick={() => startEdit(entry)}
									>
										<strong>
											{entry.name}
											{entryOriginLabel(entry) !== null ? (
												<span className="pill mute" style={{ marginLeft: 6 }}>
													{entryOriginLabel(entry)}
												</span>
											) : null}
										</strong>
										<span>{where(entry)}</span>
									</button>
									<Sw
										label={`启用 ${entry.name}`}
										checked={entry.enabled}
										onChange={(enabled) =>
											void save(
												visible.map((item) =>
													item.id === entry.id ? { ...item, enabled } : item,
												),
												{
													closeEditor: false,
													message: enabled ? "已启用" : "已停用",
												},
											)
										}
									/>
								</div>
							)}
						</li>
					),
				)}
			</ul>
		</div>
	);
}
