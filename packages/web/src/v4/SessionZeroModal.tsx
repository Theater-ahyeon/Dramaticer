import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, useToast } from "./ui";

const ENTRY_CHIPS = [
	"以陌生来客身份初次踏入现场",
	"以失忆调查员身份被卷入异变",
	"以久别重逢的旧识身份悄然归来",
] as const;

const TENSION_CHIPS = [
	"互相戒备却被迫合作",
	"表面克制礼貌、暗藏未说破的旧账",
	"地位悬殊但彼此握有对方把柄",
] as const;

const BOUNDARY_CHIPS = [
	"保持克制写实，不强行发糖",
	"慢热推进，多留人物心理与细节",
	"允许冲突升级，避免主角降智",
] as const;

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
	const [loading, setLoading] = useState(false);
	const [busy, setBusy] = useState(false);

	// 每次重新打开时从服务端回读已存校准，避免空白字段覆盖历史配置。
	useEffect(() => {
		if (!open) return;
		let active = true;
		setEntryPoint(initialEntryPoint);
		setInitialTensionValue(initialTension);
		setBoundaries(initialBoundaries);
		setLoading(true);
		void api
			.getSessionZero(storyId)
			.then((data) => {
				if (!active) return;
				const sz = data.sessionZero;
				setEntryPoint(sz?.entryPoint ?? initialEntryPoint);
				setInitialTensionValue(sz?.initialTension ?? initialTension);
				setBoundaries(sz?.boundaries ?? initialBoundaries);
			})
			.catch(() => {
				// 读不到时保留调用方传入的初始值。
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [open, storyId, initialEntryPoint, initialTension, initialBoundaries]);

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

	const appendChip = (
		current: string,
		setter: (v: string) => void,
		chip: string,
	) => {
		const trimmed = current.trim();
		if (trimmed === "") {
			setter(chip);
			return;
		}
		if (trimmed.includes(chip)) return;
		setter(`${trimmed}；${chip}`);
	};

	const save = async () => {
		if (loading) return;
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
					用三句话帮导演对齐开场基调；可点下方灵感标签快速填入，随时可在「故事设置
					→ 写作」修改。
				</p>
				<div className="rows" style={{ gap: 10 }}>
					<div className="sz-field">
						<label className="plan-field">
							<span>主角切入点</span>
							<textarea
								// biome-ignore lint/a11y/noAutofocus: 弹窗打开即聚焦第一项
								autoFocus
								rows={2}
								className="v4in"
								placeholder="例：以失忆调查员身份刚踏入雾港"
								value={entryPoint}
								disabled={loading}
								onChange={(event) => setEntryPoint(event.target.value)}
							/>
						</label>
						<div className="sz-chips">
							{ENTRY_CHIPS.map((chip) => (
								<button
									key={chip}
									type="button"
									className="chip"
									disabled={loading}
									onClick={() => appendChip(entryPoint, setEntryPoint, chip)}
								>
									＋ {chip}
								</button>
							))}
						</div>
					</div>
					<div className="sz-field">
						<label className="plan-field">
							<span>初始关系张力</span>
							<textarea
								rows={2}
								className="v4in"
								placeholder="例：互相戒备却被迫合作"
								value={initialTensionValue}
								disabled={loading}
								onChange={(event) => setInitialTensionValue(event.target.value)}
							/>
						</label>
						<div className="sz-chips">
							{TENSION_CHIPS.map((chip) => (
								<button
									key={chip}
									type="button"
									className="chip"
									disabled={loading}
									onClick={() =>
										appendChip(
											initialTensionValue,
											setInitialTensionValue,
											chip,
										)
									}
								>
									＋ {chip}
								</button>
							))}
						</div>
					</div>
					<div className="sz-field">
						<label className="plan-field">
							<span>创作边界（可选）</span>
							<textarea
								rows={2}
								className="v4in"
								placeholder="例：保持冷峻悬疑，不强行发糖"
								value={boundaries}
								disabled={loading}
								onChange={(event) => setBoundaries(event.target.value)}
							/>
						</label>
						<div className="sz-chips">
							{BOUNDARY_CHIPS.map((chip) => (
								<button
									key={chip}
									type="button"
									className="chip"
									disabled={loading}
									onClick={() => appendChip(boundaries, setBoundaries, chip)}
								>
									＋ {chip}
								</button>
							))}
						</div>
					</div>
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
						disabled={busy || loading || !hasAnyInput}
					>
						{busy ? "保存中…" : loading ? "读取中…" : "保存并开始"}
					</button>
				</footer>
			</form>
		</div>
	);
}
