import { useEffect, useRef } from "react";
import { useOverlayEscape } from "./overlay-stack";
import type {
	ParagraphMenuTarget,
	SwipeGestureHint,
} from "./usePlayTouchGestures";

export interface ParagraphQuickMenuProps {
	readonly target: ParagraphMenuTarget;
	readonly ttsActive: boolean;
	readonly busy: boolean;
	readonly onRewrite: (target: ParagraphMenuTarget) => void;
	readonly onContinueFrom: (target: ParagraphMenuTarget) => void;
	readonly onSpeak?: (target: ParagraphMenuTarget) => void;
	readonly onCopy: (target: ParagraphMenuTarget) => void;
	readonly onClose: () => void;
}

/** 段落双击/长按微菜单：免去手机拖拽选词水滴的痛苦，一键原地改写、截断续写、朗读或复制。 */
export function ParagraphQuickMenu({
	target,
	ttsActive,
	busy,
	onRewrite,
	onContinueFrom,
	onSpeak,
	onCopy,
	onClose,
}: ParagraphQuickMenuProps) {
	const menuRef = useRef<HTMLDivElement | null>(null);
	useOverlayEscape("paragraph-quick-menu", true, onClose, "popover");

	useEffect(() => {
		const onPointerDown = (event: PointerEvent) => {
			if (
				event.target instanceof Element &&
				menuRef.current?.contains(event.target)
			) {
				return;
			}
			onClose();
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [onClose]);

	const vw = typeof window !== "undefined" ? window.innerWidth : 900;
	const vh = typeof window !== "undefined" ? window.innerHeight : 760;
	const top = Math.max(58, Math.min(target.rect.top - 48, vh - 140));
	const left = Math.max(12, Math.min(target.rect.left, vw - 290));

	return (
		<div
			ref={menuRef}
			className="para-quick-menu"
			data-testid="paragraph-quick-menu"
			style={{ top, left }}
			role="toolbar"
			aria-label="段落快捷操作"
		>
			<button
				type="button"
				className="btn gold sm"
				disabled={busy}
				onClick={() => onRewrite(target)}
			>
				改写此段
			</button>
			<button
				type="button"
				className="btn ghost sm"
				disabled={busy}
				onClick={() => onContinueFrom(target)}
			>
				从此续写
			</button>
			{ttsActive && onSpeak !== undefined && target.paragraphIndex !== null ? (
				<button
					type="button"
					className="btn ghost sm"
					onClick={() => onSpeak(target)}
				>
					朗读
				</button>
			) : null}
			<button
				type="button"
				className="btn ghost sm"
				onClick={() => onCopy(target)}
			>
				复制
			</button>
			<button
				type="button"
				className="btn ghost sm"
				aria-label="关闭段落菜单"
				onClick={onClose}
			>
				×
			</button>
		</div>
	);
}

/** 末楼左右横滑 / 右缘左扫时的轻盈视觉提示条。 */
export function SwipeGestureHintPill({
	hint,
}: {
	readonly hint: SwipeGestureHint | null;
}) {
	if (hint === null) return null;
	return (
		<output
			className={hint.armed ? "swipe-hint-pill is-armed" : "swipe-hint-pill"}
			data-testid="mobile-swipe-hint"
			data-dir={hint.dir}
		>
			{hint.label}
		</output>
	);
}
