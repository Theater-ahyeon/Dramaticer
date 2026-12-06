import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, useToast } from "./ui";

export function SessionZeroModal({
	storyId,
	open,
	initialEntryPoint = "",
	initialTension = "",
	initialBoundaries = "",
	onClose,
	onSaved,
	onSkipped,
}: {
	readonly storyId: string;
	readonly open: boolean;
	readonly initialEntryPoint?: string;
	readonly initialTension?: string;
	readonly initialBoundaries?: string;
	readonly onClose: () => void;
	readonly onSaved?: () => void;
	readonly onSkipped?: () => void;
}) {
	const toast = useToast();
	const [entryPoint, setEntryPoint] = useState(initialEntryPoint);
	const [initialTensionValue, setInitialTensionValue] =
		useState(initialTension);
	const [boundaries, setBoundaries] = useState(initialBoundaries);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		setEntryPoint(initialEntryPoint);
		setInitialTensionValue(initialTension);
		setBoundaries(initialBoundaries);
	}, [open, initialEntryPoint, initialTension, initialBoundaries]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape" && !busy) {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, busy, onClose]);

	if (!open) return null;

	const hasAnyInput =
		entryPoint.trim() !== "" ||
		initialTensionValue.trim() !== "" ||
		boundaries.trim() !== "";

	const save = async () => {
		if (!hasAnyInput) {
			toast("至少填写一项校准内容，或直接跳过");
			return;
		}
		setBusy(true);
		try {
			await api.updateSessionZero(storyId, {
				entryPoint,
				initialTension: initialTensionValue,
				boundaries,
			});
			toast("开局校准已保存");
			onSaved?.();
			onClose();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setBusy(false);
		}
	};

	const skip = async () => {
		setBusy(true);
		try {
			await api.updateSessionZero(storyId, { skipped: true });
			onSkipped?.();
			onClose();
		} catch {
			onSkipped?.();
			onClose();
		} finally {
			setBusy(false);
		}
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
		<div
			className="scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget && !busy) onClose();
			}}
		>
			{/* biome-ignore lint/a11y/useSemanticElements: 弹窗随状态挂载，不用 dialog 元素的开合接口 */}
			<form
				role="dialog"
				aria-modal="true"
				aria-label="30 秒开局校准"
				className="dialog"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}
			>
				<header>
					<h2>30 秒开局校准（可选）</h2>
					<button
						type="button"
						className="btn ghost sm"
						aria-label="关闭开局校准"
						disabled={busy}
						onClick={onClose}
					>
						✕
					</button>
				</header>
				<p className="muted">
					用三句话帮导演对齐开场基调；随时可在「故事设置 → 写作」修改或跳过。
				</p>
				<div className="rows" style={{ gap: 8 }}>
					<label className="plan-field">
						<span>主角切入点</span>
						<input
							// biome-ignore lint/a11y/noAutofocus: 弹窗打开即聚焦第一项
							autoFocus
							className="v4in"
							placeholder="例：以失忆调查员身份刚踏入雾港"
							value={entryPoint}
							onChange={(event) => setEntryPoint(event.target.value)}
						/>
					</label>
					<label className="plan-field">
						<span>初始关系张力</span>
						<input
							className="v4in"
							placeholder="例：互相戒备却被迫合作"
							value={initialTensionValue}
							onChange={(event) => setInitialTensionValue(event.target.value)}
						/>
					</label>
					<label className="plan-field">
						<span>创作边界（可选）</span>
						<input
							className="v4in"
							placeholder="例：保持冷峻悬疑，不强行发糖"
							value={boundaries}
							onChange={(event) => setBoundaries(event.target.value)}
						/>
					</label>
				</div>
				<footer>
					<button
						type="button"
						className="btn ghost"
						disabled={busy}
						onClick={() => void skip()}
					>
						跳过直接开演
					</button>
					<button
						type="submit"
						className="btn gold"
						disabled={busy || !hasAnyInput}
					>
						{busy ? "保存中…" : "保存并开始"}
					</button>
				</footer>
			</form>
		</div>
	);
}
