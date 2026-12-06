import { useEffect, useRef } from "react";

export interface ImageZoomProps {
	readonly src: string;
	readonly alt?: string;
	readonly onClose: () => void;
}

/** 全屏放大图片；点击遮罩、关闭按钮或按 Escape 退出。 */
export function ImageZoom({ src, alt = "剧情插图", onClose }: ImageZoomProps) {
	const closeRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		closeRef.current?.focus();
	}, []);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			onClose();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [onClose]);

	return (
		<dialog
			open
			className="image-zoom"
			aria-modal="true"
			aria-label="放大图片"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					onClose();
				}
			}}
		>
			<img src={src} alt={alt} />
			<button
				ref={closeRef}
				className="image-zoom-close"
				type="button"
				onClick={onClose}
			>
				关闭
			</button>
		</dialog>
	);
}
