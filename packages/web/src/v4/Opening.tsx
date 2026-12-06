import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, useLoad, useToast } from "./ui";

/**
 * 开玩之前的开场：多条开场白左右切换，后台备好的开局候选以卡片列出，点一下替换开场。
 * 玩家一开口（服务端 `atOpening` 变 false）整块消失。
 */
export function Opening({
	storyId,
	tick,
	busy,
	needsModel = false,
	onChanged,
}: {
	readonly storyId: string;
	readonly tick: number;
	readonly busy: boolean;
	readonly needsModel?: boolean;
	readonly onChanged: () => void;
}) {
	const toast = useToast();
	const greetings = useLoad(() => api.getGreetings(storyId), [storyId, tick]);
	const openings = useLoad(
		() => api.getOpenings(storyId, "pending"),
		[storyId, tick],
	);
	const [working, setWorking] = useState(false);
	// 候选在后台生成：刚导卡或点了换一批时，没出来之前隔一会儿再看一次。
	const [waitingSince, setWaitingSince] = useState<number | null>(null);
	const [manual, setManual] = useState(false);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const pending = openings.data?.candidates ?? [];
	const pendingCount = pending.length;

	useEffect(() => {
		if (waitingSince === null) return;
		const timer = window.setInterval(() => {
			if (Date.now() - waitingSince > 60_000) {
				setWaitingSince(null);
				setManual(false);
			} else openings.reload();
		}, 1500);
		return () => window.clearInterval(timer);
	}, [waitingSince, openings.reload]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在候选数量变化时判断是否等到了
	useEffect(() => {
		if (waitingSince !== null && pendingCount > 0) {
			setWaitingSince(null);
			setManual(false);
		}
	}, [pendingCount]);

	// 只有在确认已连接模型、处于开场态、且已有楼层/角色卡可能触发后台生成时才静默等待；
	// 0 渠道时绝不假装「后台正在构思」。
	const loaded = openings.data !== null && greetings.data !== null;
	const atOpening = greetings.data?.atOpening === true;
	const hasCardGreeting = (greetings.data?.greetings.length ?? 0) > 0;
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在首次载入且满足条件时判断
	useEffect(() => {
		if (needsModel) {
			setWaitingSince(null);
			setManual(false);
			return;
		}
		if (loaded && atOpening && hasCardGreeting && pendingCount === 0) {
			setWaitingSince(Date.now());
		}
	}, [loaded, atOpening, hasCardGreeting, needsModel]);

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
					disabled={disabled}
					onClick={regenerate}
				>
					生成开局候选
				</button>
				{waitingSince !== null ? (
					<span className="muted" style={{ fontSize: 12.5 }}>
						后台正在构思开局候选…
					</span>
				) : null}
			</div>
		);
	}

	return (
		<section className="opening" aria-label="开场">
			{total > 1 ? (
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
				disabled={disabled || manual}
				onClick={regenerate}
			>
				{manual ? "生成中…" : "换一批开局"}
			</button>
		</section>
	);
}
