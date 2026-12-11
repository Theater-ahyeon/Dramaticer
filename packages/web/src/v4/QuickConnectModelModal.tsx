import type { ChannelsView } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { ChannelWizard } from "./ChannelWizard";
import { bindModalDialogDismiss } from "./branch-tree-layout";
import { useOverlayEscape } from "./overlay-stack";
import { TLink, errorText, useToast } from "./ui";

/** 原地快速连接模型弹窗：未连模型时在故事页就地完成供应商密钥配置，保存后不跳页继续写作。 */
export function QuickConnectModelModal({
	open,
	storyId,
	initialChannels,
	onClose,
	onConnected,
}: {
	readonly open: boolean;
	readonly storyId: string;
	readonly initialChannels: ChannelsView | null;
	readonly onClose: () => void;
	readonly onConnected: (next: ChannelsView) => void;
}) {
	const toast = useToast();
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const [channels, setChannels] = useState<ChannelsView | null>(
		initialChannels,
	);
	const [loadErr, setLoadErr] = useState<string | null>(null);

	useOverlayEscape("quick-connect-model", open, onClose, "modal");

	useEffect(() => {
		if (initialChannels !== null) setChannels(initialChannels);
	}, [initialChannels]);

	useEffect(() => {
		if (!open || channels !== null) return;
		let alive = true;
		setLoadErr(null);
		api
			.getChannels()
			.then((next) => {
				if (alive) setChannels(next);
			})
			.catch((err: unknown) => {
				if (alive) setLoadErr(errorText(err));
			});
		return () => {
			alive = false;
		};
	}, [open, channels]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!open || dialog === null) return;
		if (!dialog.open && typeof dialog.showModal === "function") {
			dialog.showModal();
		}
		const unbind = bindModalDialogDismiss(dialog, onClose);
		return () => {
			unbind();
			if (dialog.open && typeof dialog.close === "function") {
				dialog.close();
			}
		};
	}, [open, onClose]);

	if (!open) return null;

	const returnTo = encodeURIComponent(
		`/stories/${encodeURIComponent(storyId)}/play`,
	);

	return (
		<dialog
			ref={dialogRef}
			closedby="any"
			className="shortcuts-dialog"
			data-testid="quick-connect-model-modal"
			aria-label="快速连接写作模型"
		>
			<div className="shortcuts-head">
				<strong>快速连接写作模型</strong>
				<form method="dialog">
					<button
						type="submit"
						className="btn ghost sm"
						aria-label="关闭快速连接模型弹窗"
						onClick={onClose}
					>
						×
					</button>
				</form>
			</div>
			<div className="shortcuts-body">
				<p className="muted" style={{ marginTop: 0 }}>
					填入供应商 API
					Key（或选择本地服务），保存测试通过后立刻留在当前故事继续写。
				</p>
				{loadErr !== null ? (
					<div className="v4err" role="alert">
						<span>{loadErr}</span>
					</div>
				) : channels === null ? (
					<p className="muted">正在读取模型渠道…</p>
				) : (
					<ChannelWizard
						view={channels}
						onSaved={(next) => {
							toast("模型已连通，可以继续写故事");
							onConnected(next);
							onClose();
						}}
					/>
				)}
				<div style={{ marginTop: 12, textAlign: "right" }}>
					<TLink
						to={`/settings?returnTo=${returnTo}`}
						className="btn ghost sm"
						onClick={onClose}
					>
						前往完整模型设置 →
					</TLink>
				</div>
			</div>
		</dialog>
	);
}
