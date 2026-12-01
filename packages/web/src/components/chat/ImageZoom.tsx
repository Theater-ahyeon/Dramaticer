import { useEffect, useRef } from "react";
import { trapTab } from "../../v4/menu";
import { rememberFocus } from "../../v4/ui";

export interface ImageZoomProps {
	readonly src: string;
	readonly onClose: () => void;
}

/** 全屏放大图片；点击遮罩、关闭按钮或按 Escape 退出。 */
export function ImageZoom({ src, onClose }: ImageZoomProps) {
	const closeButton = useRef<HTMLButtonElement | null>(null);
	const closeNow = useRef(onClose);
	closeNow.current = onClose;

	useEffect(() => {
		const back = rememberFocus();
		closeButton.current?.focus();
		// 键盘焦点可能还在打开它的图片上，Esc 挂在窗口上才收得到。
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			closeNow.current();
		};
		window.addEventListener("keydown", onEscape);
		return () => {
			window.removeEventListener("keydown", onEscape);
			back();
		};
	}, []);

	return (
		<dialog
			open
			className="image-zoom"
			aria-modal="true"
			aria-label="放大图片"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={trapTab}
		>
			<img src={src} alt="剧情插图" />
			<button
				ref={closeButton}
				className="image-zoom-close"
				type="button"
				onClick={onClose}
			>
				关闭
			</button>
		</dialog>
	);
}
