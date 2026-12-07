import type { ForkStoryResponse } from "@dramaticer/protocol";
import { useEffect } from "react";
import {
	type NodeCorrectMode,
	resolveUniqueSelectionRange,
} from "./SelectionRewritePopover";
import { TLink, isImeComposing } from "./ui";

export interface FixDraftState {
	readonly nodeId: string;
	readonly quote: string;
	readonly mode: NodeCorrectMode;
	readonly range?: { readonly start: number; readonly end: number };
	readonly persistWill: boolean;
}

export interface CheckpointDraftState {
	readonly nodeId: string;
	readonly floorNo: number | undefined;
	readonly label: string;
	readonly existing: boolean;
	readonly busy: boolean;
	readonly error: string | null;
}

export interface ForkDraftState {
	readonly nodeId: string;
	readonly floorNo: number | undefined;
	readonly title: string;
	readonly busy: boolean;
	readonly error: string | null;
	readonly result: ForkStoryResponse | null;
}

/** 楼层内嵌划选改写 / 截断续写确认表单。 */
export function FloorFixForm({
	nodeRaw,
	activeFix,
	fixText,
	fixBusy,
	onChangeFix,
	onChangeFixText,
	onSubmit,
}: {
	readonly nodeRaw: string;
	readonly activeFix: FixDraftState;
	readonly fixText: string;
	readonly fixBusy: boolean;
	readonly onChangeFix: (next: FixDraftState | null) => void;
	readonly onChangeFixText: (value: string) => void;
	readonly onSubmit: () => void;
}) {
	return (
		<form
			className="fixbox"
			aria-label={
				activeFix.mode === "truncate_continue" ? "从此处截断续写" : "划选改写"
			}
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit();
			}}
		>
			<label>
				<span>
					{activeFix.mode === "truncate_continue"
						? "截断锚点（将保留此处之前并从头续写之后）"
						: "要改写的原文（可先划选正文自动填入）"}
				</span>
				<textarea
					rows={2}
					value={activeFix.quote}
					placeholder="请先在正文中划选文字，或在此粘贴原句"
					onChange={(event) => {
						const nextQuote = event.target.value;
						const nextRange = resolveUniqueSelectionRange(nodeRaw, nextQuote);
						const { range: _prevRange, ...rest } = activeFix;
						onChangeFix({
							...rest,
							quote: nextQuote,
							...(nextRange === undefined ? {} : { range: nextRange }),
						});
					}}
				/>
			</label>
			<label>
				<span>
					{activeFix.mode === "truncate_continue"
						? "续写要求（可选）"
						: "改成什么样"}
				</span>
				<textarea
					rows={2}
					value={fixText}
					placeholder={
						activeFix.mode === "truncate_continue"
							? "从此处往后怎么展开（留空则按当前剧情自然续写）"
							: "改成…"
					}
					onChange={(event) => onChangeFixText(event.target.value)}
				/>
			</label>
			<label
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					fontSize: "0.85rem",
				}}
			>
				<input
					type="checkbox"
					checked={activeFix.persistWill}
					onChange={(event) =>
						onChangeFix({
							...activeFix,
							persistWill: event.target.checked,
						})
					}
				/>
				<span>将这次改写要求设为持久偏好</span>
			</label>
			<div className="fixbox-acts">
				<button
					type="button"
					className="btn ghost sm"
					onClick={() => onChangeFix(null)}
					disabled={fixBusy}
				>
					取消
				</button>
				<button
					type="submit"
					className="btn gold sm"
					disabled={
						fixBusy ||
						activeFix.quote.trim() === "" ||
						(activeFix.mode === "replace" && fixText.trim() === "")
					}
				>
					{fixBusy
						? "改写中…"
						: activeFix.mode === "truncate_continue"
							? "截断并续写"
							: "只改这一段"}
				</button>
			</div>
		</form>
	);
}

/** 楼层命名存档点与分叉独立故事弹窗集合。 */
export function FloorActionDialogs({
	checkpointDraft,
	onChangeCheckpointLabel,
	onCloseCheckpoint,
	onSubmitCheckpoint,
	onRemoveCheckpoint,
	forkDraft,
	onChangeForkTitle,
	onCloseFork,
	onConfirmFork,
	onOpenStory,
}: {
	readonly checkpointDraft: CheckpointDraftState | null;
	readonly onChangeCheckpointLabel: (label: string) => void;
	readonly onCloseCheckpoint: () => void;
	readonly onSubmitCheckpoint: () => void;
	readonly onRemoveCheckpoint: () => void;
	readonly forkDraft: ForkDraftState | null;
	readonly onChangeForkTitle: (title: string) => void;
	readonly onCloseFork: () => void;
	readonly onConfirmFork: () => void;
	readonly onOpenStory?: (storyId: string) => void;
}) {
	useEffect(() => {
		if (checkpointDraft === null && forkDraft === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			if (checkpointDraft !== null && !checkpointDraft.busy) {
				onCloseCheckpoint();
			} else if (forkDraft !== null && !forkDraft.busy) {
				onCloseFork();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [checkpointDraft, forkDraft, onCloseCheckpoint, onCloseFork]);

	return (
		<>
			{checkpointDraft !== null ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div
					className="scrim"
					onClick={(event) => {
						if (event.target === event.currentTarget && !checkpointDraft.busy) {
							onCloseCheckpoint();
						}
					}}
				>
					<div
						className="card"
						// biome-ignore lint/a11y/useSemanticElements: 受控弹窗按状态挂载
						role="dialog"
						aria-modal="true"
						aria-label={
							checkpointDraft.existing ? "管理命名存档点" : "设为命名存档点"
						}
						style={{
							width: "min(440px, 100%)",
							padding: 18,
							background: "var(--sheet)",
							boxShadow: "var(--lift)",
							display: "grid",
							gap: 12,
						}}
					>
						<form
							style={{ display: "grid", gap: 12 }}
							onSubmit={(event) => {
								event.preventDefault();
								onSubmitCheckpoint();
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
								}}
							>
								<h3 style={{ margin: 0 }}>
									{checkpointDraft.existing ? "管理存档点" : "设为存档点"}
									{checkpointDraft.floorNo !== undefined
										? ` · 第 ${checkpointDraft.floorNo} 楼`
										: ""}
								</h3>
								<button
									type="button"
									className="btn ghost sm"
									disabled={checkpointDraft.busy}
									onClick={onCloseCheckpoint}
								>
									关闭
								</button>
							</div>
							<p className="muted" style={{ margin: 0, fontSize: 13 }}>
								为该楼层标记易识别的名称，方便在分支树中筛选、回跳或分叉。
							</p>
							<label style={{ display: "grid", gap: 6 }}>
								<span className="muted" style={{ fontSize: 13 }}>
									存档点名称
								</span>
								<input
									type="text"
									className="v4in"
									maxLength={80}
									placeholder="例：城门决裂前 / 进入藏书室"
									value={checkpointDraft.label}
									disabled={checkpointDraft.busy}
									onChange={(event) =>
										onChangeCheckpointLabel(event.target.value)
									}
									onKeyDown={(event) => {
										if (event.key === "Enter" && isImeComposing(event)) {
											event.preventDefault();
										}
									}}
								/>
							</label>
							{checkpointDraft.error !== null ? (
								<div className="v4err" role="alert">
									{checkpointDraft.error}
								</div>
							) : null}
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									justifyContent: "space-between",
									gap: 8,
								}}
							>
								{checkpointDraft.existing ? (
									<button
										type="button"
										className="btn ghost sm danger-text"
										disabled={checkpointDraft.busy}
										onClick={onRemoveCheckpoint}
									>
										取消存档点
									</button>
								) : (
									<span />
								)}
								<div style={{ display: "flex", gap: 8 }}>
									<button
										type="button"
										className="btn ghost sm"
										disabled={checkpointDraft.busy}
										onClick={onCloseCheckpoint}
									>
										取消
									</button>
									<button
										type="submit"
										className="btn gold sm"
										disabled={
											checkpointDraft.busy ||
											checkpointDraft.label.trim().length === 0
										}
									>
										{checkpointDraft.busy ? "保存中…" : "保存存档点"}
									</button>
								</div>
							</div>
						</form>
					</div>
				</div>
			) : null}
			{forkDraft !== null ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div
					className="scrim"
					onClick={(event) => {
						if (event.target === event.currentTarget && !forkDraft.busy) {
							onCloseFork();
						}
					}}
				>
					<div
						className="card"
						// biome-ignore lint/a11y/useSemanticElements: 受控弹窗按状态挂载
						role="dialog"
						aria-modal="true"
						aria-label="从这里分叉为新故事"
						style={{
							width: "min(460px, 100%)",
							padding: 18,
							background: "var(--sheet)",
							boxShadow: "var(--lift)",
							display: "grid",
							gap: 12,
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
							}}
						>
							<h3 style={{ margin: 0 }}>
								{forkDraft.result !== null
									? "分叉故事已创建"
									: "从这里分叉为新故事"}
							</h3>
							<button
								type="button"
								className="btn ghost sm"
								disabled={forkDraft.busy}
								onClick={onCloseFork}
							>
								关闭
							</button>
						</div>
						{forkDraft.result !== null ? (
							<>
								<p style={{ margin: 0 }}>
									已创建独立故事「{forkDraft.result.story.title}
									」（包含从开局至第 {forkDraft.result.origin.floor} 楼，共{" "}
									{forkDraft.result.nodeCount} 楼，并保留原故事回链）。
								</p>
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										justifyContent: "flex-end",
										gap: 8,
									}}
								>
									<button
										type="button"
										className="btn ghost sm"
										onClick={onCloseFork}
									>
										留在当前故事
									</button>
									{onOpenStory !== undefined ? (
										<button
											type="button"
											className="btn gold sm"
											onClick={() => {
												const targetId = forkDraft.result?.story.id;
												onCloseFork();
												if (targetId !== undefined) onOpenStory(targetId);
											}}
										>
											打开新故事
										</button>
									) : (
										<TLink
											className="btn gold sm"
											to={`/stories/${encodeURIComponent(forkDraft.result.story.id)}/play`}
											onClick={onCloseFork}
										>
											打开新故事
										</TLink>
									)}
								</div>
							</>
						) : (
							<form
								style={{ display: "grid", gap: 12 }}
								onSubmit={(event) => {
									event.preventDefault();
									onConfirmFork();
								}}
							>
								<p className="muted" style={{ margin: 0, fontSize: 13 }}>
									将从
									{forkDraft.floorNo !== undefined
										? `第 ${forkDraft.floorNo} 楼`
										: "当前楼层"}
									复制开局至此处的有效主线楼层、角色、世界设定与当前状态为独立新故事。原故事与后续分支保持不变。
								</p>
								<label style={{ display: "grid", gap: 6 }}>
									<span className="muted" style={{ fontSize: 13 }}>
										新故事标题
									</span>
									<input
										type="text"
										className="v4in"
										maxLength={200}
										value={forkDraft.title}
										disabled={forkDraft.busy}
										onChange={(event) => onChangeForkTitle(event.target.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter" && isImeComposing(event)) {
												event.preventDefault();
											}
										}}
									/>
								</label>
								{forkDraft.error !== null ? (
									<div className="v4err" role="alert">
										{forkDraft.error}
									</div>
								) : null}
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										justifyContent: "flex-end",
										gap: 8,
									}}
								>
									<button
										type="button"
										className="btn ghost sm"
										disabled={forkDraft.busy}
										onClick={onCloseFork}
									>
										取消
									</button>
									<button
										type="submit"
										className="btn gold sm"
										disabled={forkDraft.busy}
									>
										{forkDraft.busy ? "分叉中…" : "确认分叉"}
									</button>
								</div>
							</form>
						)}
					</div>
				</div>
			) : null}
		</>
	);
}
