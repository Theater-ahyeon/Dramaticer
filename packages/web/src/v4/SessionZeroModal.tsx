import { useState } from "react";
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

	if (!open) return null;

	const save = async () => {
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
		<div className="scrim">
			{/* biome-ignore lint/a11y/useSemanticElements: 弹窗随状态挂载，不用 dialog 元素的开合接口 */}
			<div
				role="dialog"
				aria-modal="true"
				aria-label="30 秒开局校准"
				style={{ display: "contents" }}
			>
				<form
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
							aria-label="跳过开局校准"
							disabled={busy}
							onClick={() => void skip()}
						>
							跳过
						</button>
					</header>
					<p className="muted">
						用三句话帮导演对齐开场基调；随时可在「设置 → 写作」修改或跳过。
					</p>
					<div className="rows" style={{ gap: 8 }}>
						<label className="plan-field">
							<span>主角切入点</span>
							<input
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
					<footer
						style={{
							display: "flex",
							gap: 8,
							justifyContent: "flex-end",
							marginTop: 12,
						}}
					>
						<button
							type="button"
							className="btn ghost"
							disabled={busy}
							onClick={() => void skip()}
						>
							跳过直接开演
						</button>
						<button type="submit" className="btn gold" disabled={busy}>
							{busy ? "保存中…" : "保存并开始"}
						</button>
					</footer>
				</form>
			</div>
		</div>
	);
}
