import type { StoryGreetingsView } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { errorText, useLoad, useToast } from "./ui";
import { useServerEvents } from "./useServerEvents";

function greetingExcerpt(raw: string, maxLen = 110): string {
	const cleaned = raw
		.replace(/<(thinking|state_update|plot_note)[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length === 0) return "（空白开场白）";
	return cleaned.length <= maxLen
		? cleaned
		: `${cleaned.slice(0, maxLen).trimEnd()}…`;
}

/**
 * 开玩之前的开场：多条开场白左右切换，后台备好的开局候选以卡片列出，点一下替换开场。
 * 玩家一开口（服务端 `atOpening` 变 false）整块消失。
 */
export function Opening({
	storyId,
	tick,
	busy,
	needsModel = false,
	consumeInitialGreetings,
	onChanged,
}: {
	readonly storyId: string;
	readonly tick: number;
	readonly busy: boolean;
	readonly needsModel?: boolean;
	readonly consumeInitialGreetings?: () => Promise<StoryGreetingsView>;
	readonly onChanged: () => void;
}) {
	const toast = useToast();
	const usedInitialRef = useRef<string | null>(null);
	const greetings = useLoad(
		() => {
			if (
				consumeInitialGreetings !== undefined &&
				tick === 0 &&
				usedInitialRef.current !== storyId
			) {
				usedInitialRef.current = storyId;
				return consumeInitialGreetings();
			}
			return api.getGreetings(storyId);
		},
		[storyId, tick, consumeInitialGreetings],
		{ resetKey: storyId },
	);
	const atOpening = greetings.data?.atOpening === true;
	const openings = useLoad(
		() =>
			atOpening ? api.getOpenings(storyId, "pending") : Promise.resolve(null),
		[storyId, tick, atOpening],
		{ resetKey: storyId },
	);
	const [working, setWorking] = useState(false);
	// 仅在服务端明确报告存在运行中/待执行开局生成任务，或玩家手动触发生成时才轮询。
	const [waitingSince, setWaitingSince] = useState<number | null>(null);
	const [manual, setManual] = useState(false);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const pending = openings.data?.candidates ?? [];
	const pendingCount = pending.length;
	const serverGenerating = openings.data?.generating === true;
	const isGenerating = !needsModel && (manual || serverGenerating);

	useEffect(() => {
		if (needsModel) {
			setWaitingSince(null);
			setManual(false);
			return;
		}
		if (serverGenerating && waitingSince === null) {
			setWaitingSince(Date.now());
		} else if (!serverGenerating && !manual && waitingSince !== null) {
			setWaitingSince(null);
		}
	}, [needsModel, serverGenerating, manual, waitingSince]);

	const sseConnected = useServerEvents(
		atOpening ? storyId : null,
		(event) => {
			if (
				(event.storyId === undefined ||
					event.storyId === null ||
					event.storyId === storyId) &&
				(event.kind === "jobs.updated" || event.kind === "story.updated")
			) {
				openings.reload();
			}
		},
		isGenerating && waitingSince !== null,
	);

	useEffect(() => {
		if (!isGenerating || waitingSince === null) return;
		if (sseConnected) {
			const timeout = window.setTimeout(() => {
				if (Date.now() - waitingSince > 60_000) {
					setWaitingSince(null);
					setManual(false);
				}
			}, 60_000);
			return () => window.clearTimeout(timeout);
		}
		const timer = window.setInterval(() => {
			if (Date.now() - waitingSince > 60_000) {
				setWaitingSince(null);
				setManual(false);
			} else openings.reload();
		}, 15_000);
		return () => window.clearInterval(timer);
	}, [isGenerating, waitingSince, sseConnected, openings.reload]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 候选就绪或服务端任务结束时立即停止轮询
	useEffect(() => {
		if (waitingSince === null) return;
		if (pendingCount > 0) {
			setWaitingSince(null);
			setManual(false);
			return;
		}
		if (
			manual &&
			openings.data !== null &&
			openings.data.generating === false &&
			Date.now() - waitingSince > 2500
		) {
			setWaitingSince(null);
			setManual(false);
		}
	}, [pendingCount, openings.data, manual]);

	const view = greetings.data;
	if (view === null || !view.atOpening) return null;
	const total = view.greetings.length;
	const current = view.current;
	const disabled = busy || working;

	const run = async (action: () => Promise<unknown>) => {
		setWorking(true);
		try {
			await action();
			onChanged();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setWorking(false);
		}
	};

	const step = (delta: number) => {
		const from = current ?? (delta > 0 ? -1 : 0);
		const next = (from + delta + total) % total;
		void run(() => api.chooseGreeting(storyId, next));
	};

	const regenerate = () => {
		if (needsModel) {
			toast("请先前往「全局设置」连接模型后再生成开局候选");
			return;
		}
		void run(async () => {
			await api.generateOpenings(storyId);
			setManual(true);
			setWaitingSince(Date.now());
		});
	};

	if (total < 2 && pending.length === 0 && !manual) {
		if (needsModel) return null;
		return (
			<div className="opening">
				<button
					type="button"
					className="btn sm"
					disabled={disabled || serverGenerating}
					onClick={regenerate}
				>
					{serverGenerating ? "生成中…" : "生成开局候选"}
				</button>
				{serverGenerating ? (
					<output className="muted" style={{ fontSize: 12.5 }}>
						正在生成开局候选…
					</output>
				) : null}
			</div>
		);
	}

	return (
		<section className="opening" aria-label="开场">
			{total > 1 ? (
				<div className="greet-gallery-wrap">
					<div className="greetnav">
						<button
							type="button"
							aria-label="上一条开场白"
							disabled={disabled}
							onClick={() => step(-1)}
						>
							‹
						</button>
						<span>
							开场白 {current === null ? "—" : current + 1} / {total}
						</span>
						<button
							type="button"
							aria-label="下一条开场白"
							disabled={disabled}
							onClick={() => step(1)}
						>
							›
						</button>
					</div>
					<section
						className="greet-gallery"
						data-testid="opening-gallery"
						aria-label="开场白画廊"
					>
						{view.greetings.map((rawGreeting, idx) => {
							const isActive = current === idx;
							const excerpt = greetingExcerpt(rawGreeting);
							return (
								<button
									key={`greet-${idx}-${rawGreeting.slice(0, 16)}`}
									type="button"
									className={isActive ? "greet-card is-active" : "greet-card"}
									aria-pressed={isActive}
									disabled={disabled}
									onClick={() => {
										if (!isActive) {
											void run(() => api.chooseGreeting(storyId, idx));
										}
									}}
								>
									<span className="greet-card-head">
										<strong>开场 #{idx + 1}</strong>
										<span className="muted num">
											{rawGreeting.trim().length} 字
										</span>
										{isActive ? <span className="pill gold">当前</span> : null}
									</span>
									<span className="greet-card-body">{excerpt}</span>
								</button>
							);
						})}
					</section>
				</div>
			) : null}
			{pending.length > 0 ? (
				<ul className="opencards" aria-label="开局候选">
					{pending.map((candidate) => {
						const expanded = expandedIds.has(candidate.id);
						return (
							<li key={candidate.id} className="opencard-wrap">
								<button
									type="button"
									className={expanded ? "opencard is-expanded" : "opencard"}
									disabled={disabled}
									onClick={() =>
										void run(() => api.pickOpening(storyId, candidate.id))
									}
								>
									{candidate.raw}
								</button>
								{candidate.raw.length > 160 ? (
									<button
										type="button"
										className="btn ghost sm opencard-expand"
										onClick={() =>
											setExpandedIds((prev) => {
												const next = new Set(prev);
												if (next.has(candidate.id)) next.delete(candidate.id);
												else next.add(candidate.id);
												return next;
											})
										}
									>
										{expanded ? "收起预览" : "展开全文"}
									</button>
								) : null}
							</li>
						);
					})}
				</ul>
			) : null}
			<button
				type="button"
				className="btn sm"
				disabled={disabled || isGenerating}
				onClick={regenerate}
			>
				{isGenerating ? "生成中…" : "换一批开局"}
			</button>
		</section>
	);
}
