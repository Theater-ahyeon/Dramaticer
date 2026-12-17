import type { StoryLoreView } from "@dramaticer/protocol";
import { useRef, useState } from "react";
import { api } from "../api";
import { loreBatchApi } from "../api/lore-batch-api";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

const ROW_SP = { justifyContent: "space-between", gap: "8px" } as const;

export function StoryLoreEditor({
	storyId,
	lore,
	busy,
	runBusy,
	onRefreshLore,
}: {
	readonly storyId: string;
	readonly lore: StoryLoreView | null;
	readonly busy: boolean;
	readonly runBusy: (
		fn: () => Promise<void>,
		fallback: string,
	) => Promise<void>;
	readonly onRefreshLore: (() => Promise<void>) | undefined;
}) {
	const toast = useToast();
	const [editingLoreId, setEditingLoreId] = useState<string | null>(null);
	const [loreContentDraft, setLoreContentDraft] = useState("");
	const worldInput = useRef<HTMLInputElement>(null);
	const handleSaveLore = (entryId: string) =>
		runBusy(async () => {
			const clean = loreContentDraft.trim();
			if (!clean) return;
			await api.call(
				"POST",
				`/api/stories/${encodeURIComponent(storyId)}/lore-copy/${encodeURIComponent(entryId)}`,
				{ content: clean },
			);
			setEditingLoreId(null);
			await onRefreshLore?.();
			toast("已保存设定副本修改");
		}, "保存设定修改失败");

	const handleToggleLoreConst = (entryId: string, constant: boolean) =>
		runBusy(async () => {
			await loreBatchApi.runAction(
				storyId,
				constant ? "unset_constant" : "set_constant",
				[entryId],
			);
			await onRefreshLore?.();
			toast(constant ? "已切换为按需触发" : "已设为常驻设定");
		}, "更新设定常驻状态失败");

	return (
		<>
			<div className="next-row" style={ROW_SP}>
				<strong>本故事设定（{lore?.entries.length ?? 0}）</strong>
				<button
					type="button"
					className="next-btn"
					disabled={busy}
					onClick={() => worldInput.current?.click()}
				>
					导入世界书
				</button>
				<input
					hidden
					ref={worldInput}
					type="file"
					accept=".json,application/json"
					multiple
					data-testid={NEXT_TESTIDS.wbLoreImportInput}
					onChange={(event) => {
						const files = Array.from(event.currentTarget.files ?? []);
						event.currentTarget.value = "";
						if (!files.length) return;
						void runBusy(async () => {
							const worlds = await Promise.all(
								files.map((file) => file.text()),
							);
							const result = await api.importCard(storyId, { worlds });
							await onRefreshLore?.();
							const { inserted, existing, skipped } = result.imported.lore;
							toast(
								`设定新增 ${inserted} 条，已有 ${existing} 条，跳过 ${skipped} 条`,
							);
						}, "导入世界书失败");
					}}
				/>
			</div>
			{lore && lore.entries.length > 0 ? (
				lore.entries.map((entry) => {
					const editing = editingLoreId === entry.id;
					return (
						<div
							key={entry.id}
							className="next-card next-stack"
							style={{ padding: "8px 10px", gap: "6px" }}
						>
							<div className="next-row" style={ROW_SP}>
								<div style={{ minWidth: 0, flex: 1 }}>
									<div>{entry.name}</div>
									<div className="next-muted">
										{entry.constant ? "常驻" : "按需触发"}
									</div>
								</div>
								<div className="next-row" style={{ flexShrink: 0, gap: "4px" }}>
									<button
										type="button"
										className={
											entry.constant ? "next-btn next-btn-primary" : "next-btn"
										}
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.wbLoreToggleConstPrefix}${entry.id}`}
										onClick={() =>
											void handleToggleLoreConst(entry.id, entry.constant)
										}
									>
										{entry.constant ? "取消常驻" : "设为常驻"}
									</button>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.wbLoreEditBtnPrefix}${entry.id}`}
										onClick={() => {
											if (editing) return setEditingLoreId(null);
											setEditingLoreId(entry.id);
											setLoreContentDraft(entry.content);
										}}
									>
										{editing ? "取消" : "编辑"}
									</button>
								</div>
							</div>
							{editing ? (
								<div className="next-stack" style={{ gap: "6px" }}>
									<textarea
										className="next-input"
										rows={3}
										aria-label={`编辑设定 ${entry.name}`}
										disabled={busy}
										value={loreContentDraft}
										data-testid={`${NEXT_TESTIDS.wbLoreEditInputPrefix}${entry.id}`}
										onChange={(e) => setLoreContentDraft(e.target.value)}
									/>
									<button
										type="button"
										className="next-btn next-btn-primary"
										disabled={busy || !loreContentDraft.trim()}
										data-testid={`${NEXT_TESTIDS.wbLoreEditSavePrefix}${entry.id}`}
										onClick={() => void handleSaveLore(entry.id)}
									>
										保存设定
									</button>
								</div>
							) : null}
						</div>
					);
				})
			) : (
				<p className="next-muted">暂无设定条目</p>
			)}
		</>
	);
}
