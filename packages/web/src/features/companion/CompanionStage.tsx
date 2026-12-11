import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useOverlay } from "../../lib/overlay-stack";
import {
	type AvatarPoseState,
	type AvatarRenderer,
	DEFAULT_AVATAR_RENDERERS,
	isSafeVisualAssetUrl,
	resolveAvatarRender,
	resolveCastSlotLayout,
} from "./avatar-renderer";
import "./companion.css";

export interface CompanionDialogueView {
	readonly speaker?: string;
	readonly text: string;
}

export interface CompanionStageProps {
	readonly sceneTitle?: string;
	readonly sceneMood?: string;
	readonly backgroundUrl?: string | null;
	readonly cast: readonly AvatarPoseState[];
	readonly activeSpeakerId?: string | null;
	/** U7 P2 约束：仅当故事确实拥有视觉素材时，才展示 VN 全屏入口。 */
	readonly hasVisualAssets: boolean;
	readonly dialogue?: CompanionDialogueView | null;
	readonly avatarRenderers?: readonly AvatarRenderer[];
	readonly vnOpen?: boolean;
	readonly defaultVnOpen?: boolean;
	readonly onVnOpenChange?: (open: boolean) => void;
	readonly onSelectCharacter?: (characterId: string) => void;
}

const MOOD_LABELS: Readonly<Record<string, string>> = {
	calm: "平静",
	tense: "紧张",
	mystery: "悬疑",
	rain: "雨夜",
	battle: "激战",
	warm: "温和",
};

function formatMoodLabel(mood?: string): string {
	if (mood === undefined || mood.trim().length === 0) return "平静";
	const key = mood.trim().toLowerCase();
	return MOOD_LABELS[key] ?? mood.trim();
}

export function CompanionStage({
	sceneTitle = "当前舞台",
	sceneMood = "calm",
	backgroundUrl = null,
	cast,
	activeSpeakerId = null,
	hasVisualAssets,
	dialogue = null,
	avatarRenderers = DEFAULT_AVATAR_RENDERERS,
	vnOpen,
	defaultVnOpen = false,
	onVnOpenChange,
	onSelectCharacter,
}: CompanionStageProps) {
	const vnTitleId = useId();
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const [internalVnOpen, setInternalVnOpen] = useState(
		hasVisualAssets && defaultVnOpen,
	);
	const isVnOpen = hasVisualAssets && (vnOpen ?? internalVnOpen);

	const safeCurrentBg = isSafeVisualAssetUrl(backgroundUrl)
		? (backgroundUrl?.trim() ?? null)
		: null;
	const [bgLayers, setBgLayers] = useState<{
		readonly current: string | null;
		readonly previous: string | null;
	}>({ current: safeCurrentBg, previous: null });

	useEffect(() => {
		setBgLayers((prev) => {
			if (prev.current === safeCurrentBg) return prev;
			return { current: safeCurrentBg, previous: prev.current };
		});
	}, [safeCurrentBg]);

	const setOpenState = (next: boolean) => {
		const clamped = hasVisualAssets && next;
		if (vnOpen === undefined) {
			setInternalVnOpen(clamped);
		}
		onVnOpenChange?.(clamped);
	};

	useOverlay({
		id: `companion-vn-${vnTitleId}`,
		open: isVnOpen,
		kind: "modal",
		dismissOnEsc: true,
		onClose: () => setOpenState(false),
	});

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null) return;
		if (isVnOpen) {
			if (!dialog.open && typeof dialog.showModal === "function") {
				dialog.showModal();
			}
		} else if (dialog.open && typeof dialog.close === "function") {
			dialog.close();
		}
	}, [isVnOpen]);

	const visibleCast = useMemo(() => {
		const capped = cast.slice(0, 4);
		const slots = resolveCastSlotLayout(capped.length);
		return capped.map((actor, index) => {
			const isSpeaking =
				actor.isSpeaking === true ||
				(activeSpeakerId !== null && actor.characterId === activeSpeakerId);
			const resolved = resolveAvatarRender(actor, avatarRenderers);
			return {
				actor,
				slot: actor.slot ?? slots[index] ?? "center-left",
				isSpeaking,
				renderer: resolved.renderer,
				descriptor: resolved.descriptor,
			};
		});
	}, [cast, activeSpeakerId, avatarRenderers]);

	const moodLabel = formatMoodLabel(sceneMood);

	const renderBackgroundLayers = () => (
		<>
			{bgLayers.previous !== null ? (
				<div
					className="companion-bg-layer"
					data-stage="leaving"
					aria-hidden="true"
					style={{ backgroundImage: `url("${bgLayers.previous}")` }}
				/>
			) : null}
			{bgLayers.current !== null ? (
				<div
					className="companion-bg-layer"
					data-stage="active"
					aria-hidden="true"
					style={{ backgroundImage: `url("${bgLayers.current}")` }}
				/>
			) : null}
		</>
	);

	const renderActorList = (variant: "rail" | "vn") =>
		visibleCast.map(({ actor, slot, isSpeaking, renderer, descriptor }) => (
			<button
				key={actor.characterId}
				type="button"
				className="companion-actor"
				data-testid={
					variant === "rail" ? "companion-cast-item" : "companion-vn-cast-item"
				}
				data-slot={slot}
				data-speaking={isSpeaking ? "true" : "false"}
				onClick={() => onSelectCharacter?.(actor.characterId)}
			>
				{descriptor.kind === "custom" && renderer.renderCustom !== undefined ? (
					renderer.renderCustom(actor, descriptor)
				) : descriptor.kind === "sprite" && descriptor.src !== null ? (
					<img
						className="companion-sprite"
						src={descriptor.src}
						alt={descriptor.alt}
						loading="lazy"
					/>
				) : (
					<span className="companion-monogram" aria-hidden="true">
						{descriptor.monogram}
					</span>
				)}
				<span className="companion-actor-name">{actor.name}</span>
				<span className="companion-actor-expr">
					{descriptor.expressionLabel}
				</span>
			</button>
		));

	return (
		<aside
			className="companion-root"
			data-testid="companion-stage"
			data-has-assets={hasVisualAssets ? "true" : "false"}
		>
			<header className="companion-head">
				<div className="companion-meta">
					<h3 className="companion-title">{sceneTitle}</h3>
					<span className="companion-mood" data-testid="companion-mood">
						{moodLabel}
					</span>
				</div>
				{hasVisualAssets ? (
					<button
						type="button"
						className="companion-btn"
						data-testid="companion-vn-toggle"
						onClick={() => setOpenState(!isVnOpen)}
					>
						{isVnOpen ? "退出 VN 全屏" : "VN 全屏"}
					</button>
				) : null}
			</header>

			<div className="companion-canvas" data-testid="companion-canvas">
				{renderBackgroundLayers()}
				<div className="companion-cast-row">{renderActorList("rail")}</div>
			</div>

			{isVnOpen ? (
				<dialog
					ref={dialogRef}
					className="companion-vn"
					aria-labelledby={vnTitleId}
					data-testid="companion-vn-overlay"
					onCancel={(event) => {
						event.preventDefault();
						setOpenState(false);
					}}
					onClose={() => setOpenState(false)}
				>
					<div className="companion-vn-stage">
						{renderBackgroundLayers()}
						<div className="companion-vn-topbar">
							<div className="companion-meta">
								<h1 id={vnTitleId} className="companion-title">
									{sceneTitle}
								</h1>
								<span className="companion-mood">{moodLabel}</span>
							</div>
							<button
								type="button"
								className="companion-btn"
								data-testid="companion-vn-close"
								onClick={() => setOpenState(false)}
							>
								退出全屏（Esc）
							</button>
						</div>

						<div className="companion-vn-cast">{renderActorList("vn")}</div>

						<div
							className="companion-vn-dialogue"
							data-testid="companion-vn-dialogue"
						>
							{dialogue?.speaker ? (
								<div className="companion-vn-speaker">{dialogue.speaker}</div>
							) : null}
							<p className="companion-vn-text">
								{dialogue?.text ?? "等待当前场景对白落笔…"}
							</p>
						</div>
					</div>
				</dialog>
			) : null}
		</aside>
	);
}
