import type { StoryCheckpointView } from "@dramaticer/protocol";
import { useState } from "react";
import type { BranchOption } from "./branch-tree";
import type { NodeMarker } from "./play-bookmarks";

/** SideStage 内的时空分支与统一节点标记面板。 */
export function SideStageBranchPanel({
	branches,
	headNodeId,
	markers,
	checkpoints,
	busy = false,
	onSwitchBranch,
	onJumpNode,
	onUpsertCheckpoint,
	onDeleteCheckpoint,
	onRemoveBookmark,
	onOpenFullTree,
}: {
	readonly branches: readonly BranchOption[];
	readonly headNodeId?: string | null;
	readonly markers: readonly NodeMarker[];
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly busy?: boolean;
	readonly onSwitchBranch?: (nodeId: string) => void;
	readonly onJumpNode?: (nodeId: string) => void;
	readonly onUpsertCheckpoint?: (
		nodeId: string,
		label: string,
	) => Promise<boolean>;
	readonly onDeleteCheckpoint?: (nodeId: string) => Promise<boolean>;
	readonly onRemoveBookmark?: (nodeId: string) => void;
	readonly onOpenFullTree?: () => void;
}) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const markerCount = markers.length;

	return (
		<div className="sec" data-testid="sidestage-branch-panel">
			<div className="label">
				<span>时空分支（{Math.max(1, branches.length)}）</span>
				{onOpenFullTree ? (
					<button
						type="button"
						className="btn gold sm"
						onClick={onOpenFullTree}
					>
						完整分支树与对比 ⤢
					</button>
				) : null}
			</div>
			{branches.length <= 1 ? (
				<p className="muted" style={{ fontSize: 13, margin: "4px 0 10px" }}>
					当前为单一主线。在任意楼层点「⋯ → 从这里分支」即可派生平行线。
				</p>
			) : (
				<div className="rows" style={{ marginBottom: 10 }}>
					{branches.map((branch) => {
						const active = branch.id === headNodeId;
						return (
							<div key={branch.id}>
								<span>
									{branch.label}
									{active ? (
										<span className="pill gold" style={{ marginLeft: 6 }}>
											当前
										</span>
									) : null}
								</span>
								{!active && onSwitchBranch ? (
									<button
										type="button"
										className="btn ghost sm"
										disabled={busy}
										onClick={() => onSwitchBranch(branch.id)}
									>
										切换
									</button>
								) : null}
							</div>
						);
					})}
				</div>
			)}

			<div className="label">
				<span>节点标记{markerCount > 0 ? ` · ${markerCount}` : ""}</span>
			</div>
			{markers.length === 0 ? (
				<p className="muted" style={{ fontSize: 13 }}>
					暂无节点标记。在任意楼层点「⋯ → 标记节点」即可添加。
				</p>
			) : (
				<div className="rows">
					{markers.map((item) => {
						const cp = checkpoints?.[item.nodeId];
						const displayLabel = cp?.label ?? item.label;
						return (
							<div key={item.nodeId} style={{ alignItems: "flex-start" }}>
								<button
									type="button"
									className="btn ghost sm"
									style={{
										flex: 1,
										justifyContent: "flex-start",
										textAlign: "left",
										whiteSpace: "normal",
									}}
									onClick={() => onJumpNode?.(item.nodeId)}
								>
									<span>
										{item.floorNo !== null ? `第 ${item.floorNo} 楼 · ` : ""}
										<strong>★ {displayLabel || "已标记"}</strong>
										{item.excerpt ? (
											<span
												className="muted"
												style={{ display: "block", fontSize: 12 }}
											>
												{item.excerpt}
											</span>
										) : null}
									</span>
								</button>
								{editingId === item.nodeId ? (
									<form
										style={{ display: "flex", gap: 4 }}
										onSubmit={(ev) => {
											ev.preventDefault();
											const trimmed = draft.trim();
											if (trimmed && onUpsertCheckpoint) {
												void onUpsertCheckpoint(item.nodeId, trimmed);
											}
											setEditingId(null);
										}}
									>
										<input
											// biome-ignore lint/a11y/noAutofocus: 编辑标记名称直接聚焦
											autoFocus
											className="v4in"
											style={{ width: 96 }}
											aria-label="修改标记名称"
											value={draft}
											onChange={(ev) => setDraft(ev.target.value)}
										/>
										<button type="submit" className="btn gold sm">
											存
										</button>
									</form>
								) : (
									<span style={{ display: "inline-flex", gap: 4 }}>
										{onUpsertCheckpoint ? (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setEditingId(item.nodeId);
													setDraft(displayLabel);
												}}
											>
												改名
											</button>
										) : null}
										<button
											type="button"
											className="btn ghost sm"
											aria-label="移除节点标记"
											onClick={() => {
												if (onDeleteCheckpoint && cp) {
													void onDeleteCheckpoint(item.nodeId);
												}
												onRemoveBookmark?.(item.nodeId);
											}}
										>
											移除
										</button>
									</span>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
