import type {
	DirectionView,
	OpenThreadStatus,
	OpenThreadView,
	StoryMemoryView,
} from "@dramaticer/protocol";

type DirectionOpenItem = DirectionView["opens"][number];
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Editable, isImeComposing, sp, useAct, useLoad, useToast } from "./ui";

export const CODEX_THREAD_STATUS_LABELS: Readonly<
	Record<OpenThreadStatus, string>
> = {
	open: "未解",
	advancing: "推进中",
	resolved: "已兑现",
	abandoned: "已搁置",
};

/** 合并后的单一伏笔条目：去重 Direction「还没收的线」与 Codex「开放伏笔」。 */
export interface UnifiedOpenThread {
	readonly key: string;
	readonly title: string;
	readonly openItem: DirectionOpenItem | null;
	readonly codexThread: OpenThreadView | null;
}

function normalizeThreadKey(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[\s\p{P}]+/gu, "");
}

/** 合并并去重方向伏笔与图谱开放伏笔为单一因果线清单。 */
export function mergeUnifiedOpenThreads(
	opens: readonly DirectionOpenItem[],
	codexThreads: readonly OpenThreadView[],
): {
	readonly items: readonly UnifiedOpenThread[];
	readonly closedCodexCount: number;
} {
	const activeThreads = codexThreads.filter(
		(thread) => thread.status === "open" || thread.status === "advancing",
	);
	const closedCodexCount = codexThreads.length - activeThreads.length;
	const matchedThreadIds = new Set<string>();
	const items: UnifiedOpenThread[] = [];

	for (const openItem of opens) {
		const norm = normalizeThreadKey(openItem.text);
		const match =
			norm.length > 0
				? activeThreads.find(
						(thread) =>
							!matchedThreadIds.has(thread.id) &&
							normalizeThreadKey(thread.title) === norm,
					)
				: undefined;
		if (match !== undefined) matchedThreadIds.add(match.id);
		items.push({
			key: `open:${openItem.id}`,
			title: openItem.text,
			openItem,
			codexThread: match ?? null,
		});
	}

	for (const thread of activeThreads) {
		if (matchedThreadIds.has(thread.id)) continue;
		items.push({
			key: `codex:${thread.id}`,
			title: thread.title,
			openItem: null,
			codexThread: thread,
		});
	}

	return { items, closedCodexCount };
}

/** 图谱独占伏笔卡片（支持就地改状态与跳转细节）。 */
export function CodexOpenThreadRow({
	storyId,
	thread,
	onUpdated,
}: {
	readonly storyId: string;
	readonly thread: OpenThreadView;
	readonly onUpdated: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	return (
		<div className="dirrow open">
			<div className="dirbody">
				<div className="dirtags">
					<span className="pill gold">
						{CODEX_THREAD_STATUS_LABELS[thread.status]}
					</span>
					<span className="pill mute">图谱伏笔</span>
				</div>
				<h3>{thread.title}</h3>
				<div className="dirctl">
					<select
						aria-label={`伏笔 ${thread.title} 状态`}
						value={thread.status}
						onChange={(event) => {
							const nextStatus = event.target.value as OpenThreadStatus;
							void act(
								() =>
									api.updateCodexThread(storyId, thread.id, {
										title: thread.title,
										status: nextStatus,
										entityIds: [...thread.entityIds],
										locationEntityId: thread.locationEntityId,
										sourceNodeId: thread.sourceNodeId,
										resolvedNodeId: thread.resolvedNodeId,
									}),
								() => {
									onUpdated();
									toast(
										`已更新伏笔状态：${CODEX_THREAD_STATUS_LABELS[nextStatus]}`,
									);
								},
							);
						}}
					>
						<option value="open">未解</option>
						<option value="advancing">推进中</option>
						<option value="resolved">已兑现</option>
						<option value="abandoned">已搁置</option>
					</select>
					<Link
						className="btn ghost sm"
						to={`/stories/${storyId}/lore?codex=threads&focus=${encodeURIComponent(thread.id)}`}
					>
						设伏细节
					</Link>
				</div>
			</div>
		</div>
	);
}

/** 导演面板内嵌「风格与偏好」区：边看正文边调文风守则与开局设定。 */
export function SideStageDirectorStyle({
	storyId,
	tick = 0,
	onChanged,
	onOpenSessionZero,
}: {
	readonly storyId: string;
	readonly tick?: number;
	readonly onChanged?: () => void;
	readonly onOpenSessionZero?: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [draft, setDraft] = useState("");
	const memory = useLoad<StoryMemoryView | null>(
		() => api.getStoryMemory(storyId).catch(() => null),
		[storyId, tick],
	);
	const base = `/stories/${encodeURIComponent(storyId)}`;

	const savePref = (
		body: Record<string, unknown>,
		message: string,
		undoBody?: Record<string, unknown>,
	) => {
		void act(
			() => api.call("POST", sp(storyId, "/memory/prefs"), body),
			() => {
				memory.reload();
				onChanged?.();
				toast(
					message,
					undoBody
						? {
								label: "撤销",
								onClick: () => {
									void act(
										() =>
											api.call("POST", sp(storyId, "/memory/prefs"), undoBody),
										() => {
											memory.reload();
											onChanged?.();
											toast("已撤销偏好变更");
										},
									);
								},
							}
						: undefined,
				);
			},
		);
	};

	const prefs = memory.data?.prefs ?? [];

	return (
		<div data-testid="director-style-panel">
			<div className="label">
				<span>文风与写作守则</span>
				<span style={{ display: "inline-flex", gap: 6 }}>
					{onOpenSessionZero ? (
						<button
							type="button"
							className="btn ghost sm"
							onClick={onOpenSessionZero}
						>
							开局设定
						</button>
					) : null}
					<Link
						to={`${base}/prefs`}
						className="btn ghost sm"
						style={{ textDecoration: "none" }}
					>
						故事设置 ›
					</Link>
				</span>
			</div>
			{memory.loading && memory.data === null ? (
				<p className="muted" style={{ fontSize: 13 }}>
					正在读取写作偏好…
				</p>
			) : prefs.length === 0 ? (
				<p className="muted" style={{ fontSize: 13, margin: "4px 0 8px" }}>
					还没有创作守则。随时写下你想要的文风、节奏或避雷，下一轮立刻生效。
				</p>
			) : (
				<div className="rows" style={{ marginBottom: 8 }}>
					{prefs.map((pref) => (
						<div
							key={pref.id}
							style={pref.disabled ? { opacity: 0.5 } : undefined}
						>
							<Editable
								as="span"
								value={pref.text}
								onCommit={(text) =>
									savePref({ id: pref.id, text }, "已更新写作偏好")
								}
							/>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() =>
									savePref(
										{ id: pref.id, disabled: !pref.disabled },
										pref.disabled ? "已恢复该偏好" : "已停用该偏好",
										{ id: pref.id, disabled: pref.disabled },
									)
								}
							>
								{pref.disabled ? "恢复" : "停用"}
							</button>
						</div>
					))}
				</div>
			)}
			<div className="diradd">
				<input
					value={draft}
					placeholder="添一条文风或守则（如：对话克制、多用细节描写）"
					onChange={(ev) => setDraft(ev.target.value)}
					onKeyDown={(ev) => {
						if (
							isImeComposing(ev) ||
							ev.key !== "Enter" ||
							draft.trim() === ""
						) {
							return;
						}
						ev.preventDefault();
						const text = draft.trim();
						setDraft("");
						savePref({ text }, "已添加写作偏好，下一轮生效");
					}}
				/>
				<button
					type="button"
					className="btn sm"
					disabled={draft.trim() === ""}
					onClick={() => {
						const text = draft.trim();
						if (!text) return;
						setDraft("");
						savePref({ text }, "已添加写作偏好，下一轮生效");
					}}
				>
					加上
				</button>
			</div>
		</div>
	);
}
