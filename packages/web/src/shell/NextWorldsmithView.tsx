import type { WorldsmithDraftView } from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";
import { useWorldsmithSession } from "./useWorldsmithSession";
import { WorldsmithChatPane } from "./worldsmith-chat-pane";
import { WorldsmithDraftPanel } from "./worldsmith-draft-panel";
import "./worldsmith-studio.css";

export interface WorldsmithReadinessItem {
	readonly id: "title" | "world" | "characters" | "opening";
	readonly label: string;
	readonly done: boolean;
}

export function computeWorldsmithReadiness(
	draft: WorldsmithDraftView | null,
): readonly WorldsmithReadinessItem[] {
	const hasTitle =
		draft !== null &&
		draft.title.trim().length > 0 &&
		draft.title.trim() !== "未命名故事";
	const hasWorld =
		draft !== null &&
		(draft.summary.trim().length > 0 ||
			draft.worldAxioms.some(
				(item) =>
					item.title.trim().length > 0 && item.content.trim().length > 0,
			));
	const hasCharacters = Boolean(
		draft?.entities.some((item) => item.name.trim().length > 0),
	);
	const hasOpening = draft !== null && draft.openingGreeting.trim().length > 0;
	return [
		{ id: "title", label: "标题", done: hasTitle },
		{ id: "world", label: "世界观", done: hasWorld },
		{ id: "characters", label: "角色", done: hasCharacters },
		{ id: "opening", label: "开场白", done: hasOpening },
	];
}

export function NextWorldsmithView() {
	const { sessionId } = useParams<{ sessionId?: string }>();
	const navigate = useNavigate();
	const toast = useToast();
	const state = useWorldsmithSession(sessionId);
	const [moreMenuOpen, setMoreMenuOpen] = useState(false);

	const readiness = useMemo(
		() => computeWorldsmithReadiness(state.draft),
		[state.draft],
	);
	const doneCount = readiness.filter((item) => item.done).length;
	const canFinalize = doneCount > 0;

	const finalize = async (): Promise<void> => {
		const result = await state.finalize();
		if (result === null) return;
		toast("已生成故事，正在进入游玩");
		navigate(`/stories/${encodeURIComponent(result.storyId)}/play`);
	};

	const saveDraft = async (): Promise<void> => {
		const before = state.dirty;
		await state.saveDraft();
		if (before && state.saveError === null) toast("草案已保存");
	};

	return (
		<section
			className="ws-studio"
			data-view="worldsmith"
			data-testid={NEXT_TESTIDS.worldsmithView}
		>
			<header className="ws-topbar">
				<div className="ws-topbar-left">
					<h1 className="ws-title">创世工坊</h1>
					<select
						aria-label="切换构思会话"
						className="ws-session-select"
						value={state.session?.id ?? ""}
						disabled={
							state.busy || state.isRunning || state.sessions.length === 0
						}
						data-testid={NEXT_TESTIDS.worldsmithSessionSelect}
						onChange={(event) => {
							const next = event.target.value;
							if (next.length > 0 && next !== state.session?.id) {
								navigate(`/worldsmith/${encodeURIComponent(next)}`);
							}
						}}
					>
						{state.sessions.map((item) => (
							<option key={item.id} value={item.id}>
								{item.title}
								{item.finalizedStoryId === null
									? ""
									: item.finalizedStoryArchived
										? "（原定稿已归档）"
										: "（已定稿）"}
							</option>
						))}
					</select>
					{state.draft === null ? null : (
						<div
							className="ws-readiness"
							aria-label={`世界草案完成度：${doneCount}/${readiness.length}`}
						>
							{readiness.map((item) => (
								<span
									key={item.id}
									className="ws-readiness-item"
									data-done={item.done}
								>
									{item.done ? "✓ " : ""}
									{item.label}
								</span>
							))}
						</div>
					)}
				</div>

				<div className="ws-topbar-actions" aria-label="构思操作">
					<button
						type="button"
						className="next-btn next-btn-ghost"
						disabled={state.busy || state.isRunning}
						data-testid={NEXT_TESTIDS.worldsmithNewBtn}
						onClick={() => void state.createSession()}
					>
						＋ 新建构思
					</button>
					<button
						type="button"
						className={
							state.dirty
								? "next-btn next-btn-primary"
								: "next-btn next-btn-ghost"
						}
						disabled={
							state.busy ||
							state.isRunning ||
							state.session === null ||
							!state.dirty
						}
						data-testid={NEXT_TESTIDS.worldsmithSaveBtn}
						onClick={() => void saveDraft()}
					>
						{state.dirty ? "保存草案 *" : "已保存"}
					</button>
					<button
						type="button"
						className="next-btn next-btn-ghost ws-desktop-only"
						disabled={state.busy || state.isRunning || state.session === null}
						data-testid={NEXT_TESTIDS.worldsmithExportPackBtn}
						onClick={() => void state.exportPack()}
					>
						导出故事包
					</button>
					<button
						type="button"
						className="next-btn next-btn-primary ws-desktop-only"
						disabled={
							state.busy ||
							state.isRunning ||
							state.session === null ||
							!canFinalize
						}
						data-testid={NEXT_TESTIDS.worldsmithFinalizeBtn}
						onClick={() => void finalize()}
					>
						生成故事并开始游玩
					</button>
					<div className="ws-mobile-more">
						<button
							type="button"
							className="next-btn next-btn-ghost"
							aria-label="更多构思操作"
							aria-haspopup="menu"
							aria-expanded={moreMenuOpen}
							disabled={state.busy || state.isRunning || state.session === null}
							data-testid={NEXT_TESTIDS.worldsmithMoreBtn}
							onClick={() => setMoreMenuOpen((value) => !value)}
						>
							⋯
						</button>
						{moreMenuOpen ? (
							<div
								className="next-popover"
								role="menu"
								aria-label="更多构思操作"
							>
								<button
									type="button"
									role="menuitem"
									disabled={
										state.busy || state.isRunning || state.session === null
									}
									onClick={() => {
										setMoreMenuOpen(false);
										void state.exportPack();
									}}
								>
									导出故事包
								</button>
								<button
									type="button"
									role="menuitem"
									disabled={
										state.busy ||
										state.isRunning ||
										state.session === null ||
										!canFinalize
									}
									onClick={() => {
										setMoreMenuOpen(false);
										void finalize();
									}}
								>
									生成故事并开始游玩
								</button>
							</div>
						) : null}
					</div>
				</div>
			</header>

			{state.saveError === null ? null : (
				<div role="alert" className="ws-error-banner">
					<div className="ws-error-banner-row">
						<span>保存失败：{state.saveError}</span>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							onClick={state.clearSaveError}
						>
							关闭
						</button>
					</div>
				</div>
			)}

			{state.error === null ? null : (
				<div role="alert" className="ws-error-banner">
					<div className="ws-error-banner-row">
						<span>{state.error}</span>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							onClick={state.clearError}
						>
							关闭
						</button>
					</div>
				</div>
			)}

			{state.loading || state.session === null || state.draft === null ? (
				<p className="next-muted">正在载入创世工坊…</p>
			) : (
				<div className="ws-grid">
					<WorldsmithChatPane
						session={state.session}
						channels={state.channels}
						stream={state.stream}
						input={state.input}
						modelAlias={state.modelAlias}
						thinking={state.thinking}
						busy={state.busy}
						isRunning={state.isRunning}
						onInputChange={state.setInput}
						onModelChange={state.setModelAlias}
						onThinkingChange={state.setThinking}
						onSend={() => void state.send()}
						onCancel={() => void state.cancel()}
					/>
					<WorldsmithDraftPanel
						key={state.session.id}
						draft={state.draft}
						disabled={state.busy || state.isRunning}
						makeKey={(prefix) =>
							`${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
						}
						onChange={state.setDraft}
						onSkillImported={(skill) => toast(`已导入技能「${skill.name}」`)}
					/>
				</div>
			)}

			<p className="next-muted">
				<Link to="/">返回书架</Link>
			</p>
		</section>
	);
}
