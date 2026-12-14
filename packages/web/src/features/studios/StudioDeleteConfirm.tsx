import { useState } from "react";

export interface StudioDeleteConfirmProps {
	readonly targetId: string | null;
	readonly targetLabel: string;
	readonly buttonLabel?: string;
	readonly disabled?: boolean;
	readonly triggerTestId: string;
	readonly confirmTestId: string;
	readonly cancelTestId: string;
	readonly onConfirm: () => Promise<void> | void;
}

/**
 * 资产工坊统一破坏性删除二次确认控件：
 * - 单击「删除」仅进入待确认状态，绝不直接发 DELETE 删库；
 * - 切换当前选中项（`targetId` 变化）时自动解除待确认状态，防串项误删。
 */
export function StudioDeleteConfirm({
	targetId,
	targetLabel,
	buttonLabel = "删除",
	disabled = false,
	triggerTestId,
	confirmTestId,
	cancelTestId,
	onConfirm,
}: StudioDeleteConfirmProps) {
	const [armedId, setArmedId] = useState<string | null>(null);
	if (!targetId) return null;

	const armed = armedId === targetId;
	if (!armed) {
		return (
			<button
				type="button"
				className="studio-btn studio-btn-danger"
				disabled={disabled}
				data-testid={triggerTestId}
				onClick={() => setArmedId(targetId)}
			>
				{buttonLabel}
			</button>
		);
	}

	return (
		<span className="studio-confirm-group" role="alert">
			<span className="studio-confirm-text">
				确认删除「{targetLabel.trim() || "当前项"}」？
			</span>
			<button
				type="button"
				className="studio-btn studio-btn-danger"
				disabled={disabled}
				data-testid={confirmTestId}
				onClick={() => {
					setArmedId(null);
					void onConfirm();
				}}
			>
				确认删除
			</button>
			<button
				type="button"
				className="studio-btn"
				disabled={disabled}
				data-testid={cancelTestId}
				onClick={() => setArmedId(null)}
			>
				取消
			</button>
		</span>
	);
}
