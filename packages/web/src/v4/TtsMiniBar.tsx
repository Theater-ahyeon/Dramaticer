import type { KeyboardEvent } from "react";
import {
	type FloorTtsStore,
	type TtsMiniBarSnapshot,
	useFloorTtsBarState,
} from "./useFloorTts";

export interface TtsMiniBarActions {
	readonly onPrev: () => void;
	readonly onTogglePause: () => void;
	readonly onNext: () => void;
	readonly onStop: () => void;
	readonly onToggleAutoContinue: () => void;
	readonly onToggleAutoContinueFloors?: () => void;
}

export interface TtsMiniBarViewProps extends TtsMiniBarActions {
	readonly snapshot: TtsMiniBarSnapshot;
}

/** 朗读控制条键盘无障碍交互：← 上一句、→ 下一句、Esc 停止朗读。 */
export function handleTtsMiniBarKeyDown(
	event: Pick<
		KeyboardEvent,
		| "key"
		| "altKey"
		| "ctrlKey"
		| "metaKey"
		| "preventDefault"
		| "stopPropagation"
	>,
	snapshot: Pick<TtsMiniBarSnapshot, "hasPrev" | "hasNext">,
	actions: Pick<TtsMiniBarActions, "onPrev" | "onNext" | "onStop">,
): boolean {
	if (event.altKey || event.ctrlKey || event.metaKey) return false;
	if (event.key === "ArrowLeft") {
		if (!snapshot.hasPrev) return false;
		event.preventDefault();
		actions.onPrev();
		return true;
	}
	if (event.key === "ArrowRight") {
		if (!snapshot.hasNext) return false;
		event.preventDefault();
		actions.onNext();
		return true;
	}
	if (event.key === "Escape") {
		event.preventDefault();
		event.stopPropagation();
		actions.onStop();
		return true;
	}
	return false;
}

/** 随行朗读迷你控制条纯展示组件（纯 CSS 令牌、零模糊、适配 390px 移动端）。 */
export function TtsMiniBarView({
	snapshot,
	onPrev,
	onTogglePause,
	onNext,
	onStop,
	onToggleAutoContinue,
	onToggleAutoContinueFloors,
}: TtsMiniBarViewProps) {
	const isLoading = snapshot.status === "loading";
	const isPaused = snapshot.status === "paused";
	const progressText =
		snapshot.floorNo !== null
			? `第 ${snapshot.floorNo} 楼 · 第 ${snapshot.currentOrder} / ${snapshot.totalParagraphs} 段`
			: `第 ${snapshot.currentOrder} / ${snapshot.totalParagraphs} 段`;

	return (
		<section
			className="tts-minibar"
			aria-label="朗读控制条"
			data-testid="tts-minibar"
			data-tts-status={snapshot.status}
			onKeyDown={(event) => {
				handleTtsMiniBarKeyDown(event, snapshot, { onPrev, onNext, onStop });
			}}
		>
			<div className="tts-minibar-info">
				<span
					className="tts-minibar-dot"
					data-status={snapshot.status}
					aria-hidden="true"
				/>
				<strong className="tts-minibar-speaker">{snapshot.speakerName}</strong>
				<span className="tts-minibar-progress num">{progressText}</span>
				{isLoading ? (
					<span className="tts-minibar-state">加载中…</span>
				) : isPaused ? (
					<span className="tts-minibar-state">已暂停</span>
				) : null}
			</div>
			<div
				className="tts-minibar-controls"
				role="toolbar"
				aria-label="朗读操作"
			>
				<button
					type="button"
					className="btn ghost sm tts-minibar-btn"
					aria-label="上一句"
					title="上一句（←）"
					disabled={!snapshot.hasPrev}
					onClick={onPrev}
				>
					上一句
				</button>
				<button
					type="button"
					className="btn sm tts-minibar-btn"
					aria-label={isPaused ? "继续朗读" : "暂停朗读"}
					title={isPaused ? "继续朗读" : "暂停朗读"}
					disabled={isLoading}
					onClick={onTogglePause}
				>
					{isLoading ? "加载中" : isPaused ? "继续" : "暂停"}
				</button>
				<button
					type="button"
					className="btn ghost sm tts-minibar-btn"
					aria-label="下一句"
					title="下一句（→）"
					disabled={!snapshot.hasNext}
					onClick={onNext}
				>
					下一句
				</button>
				<button
					type="button"
					className="btn ghost sm tts-minibar-btn"
					aria-label="停止朗读"
					title="停止朗读（Esc）"
					onClick={onStop}
				>
					停止
				</button>
				<button
					type="button"
					className={
						snapshot.autoContinue
							? "chip active tts-minibar-auto"
							: "chip tts-minibar-auto"
					}
					aria-pressed={snapshot.autoContinue}
					aria-label="自动连播本楼"
					title="当前段播完后自动播放本楼下一段"
					onClick={onToggleAutoContinue}
				>
					自动连播本楼
				</button>
				{onToggleAutoContinueFloors !== undefined ? (
					<button
						type="button"
						className={
							snapshot.autoContinueFloors
								? "chip active tts-minibar-auto"
								: "chip tts-minibar-auto"
						}
						aria-pressed={snapshot.autoContinueFloors === true}
						aria-label="跨楼连读追更"
						title="本楼听完自动续播下一楼，并自动追读新生成的回复"
						onClick={onToggleAutoContinueFloors}
					>
						跨楼连读
					</button>
				) : null}
			</div>
		</section>
	);
}

/** 停靠在输入台上方的随行朗读控制条：仅在正在播放或暂停时渲染，订阅独立 TTS 状态机。 */
export function TtsMiniBar({ store }: { readonly store: FloorTtsStore }) {
	const snapshot = useFloorTtsBarState(store);
	if (snapshot === null) return null;
	return (
		<TtsMiniBarView
			snapshot={snapshot}
			onPrev={() => {
				store.prevParagraph();
			}}
			onTogglePause={() => {
				store.togglePause();
			}}
			onNext={() => {
				store.nextParagraph();
			}}
			onStop={() => {
				store.stop();
			}}
			onToggleAutoContinue={() => {
				store.toggleAutoContinue();
			}}
			onToggleAutoContinueFloors={() => {
				store.toggleAutoContinueFloors();
			}}
		/>
	);
}
