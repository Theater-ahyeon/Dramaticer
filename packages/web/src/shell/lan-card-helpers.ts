import type {
	LanAccessStatus,
	LanPairingTokenView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useToast } from "../lib/toast";

export function formatLanMode(status: LanAccessStatus | null): string {
	if (status === null) return "读取中…";
	if (!status.enabled) return "未开启（仅本机回环）";
	if (status.mode === "cli_host") {
		return `命令行托管（端口 ${status.port ?? "-"}）`;
	}
	return `已开启（端口 ${status.port ?? "-"}）`;
}

export function useLanPairingCard() {
	const toast = useToast();
	const [status, setStatus] = useState<LanAccessStatus | null>(null);
	const [pairing, setPairing] = useState<LanPairingTokenView | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const loadStatus = useCallback(async () => {
		try {
			setStatus(await api.lan.getStatus());
		} catch (err) {
			setError(err);
		}
	}, []);

	useEffect(() => {
		void loadStatus();
	}, [loadStatus]);

	const copyText = (label: string, text: string) => {
		void Promise.resolve(navigator.clipboard?.writeText(text))
			.then(() => toast(`已复制${label}`))
			.catch(() => toast(`请手动复制${label}：${text}`));
	};

	const run = (task: () => Promise<void>) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		void task()
			.catch(setError)
			.finally(() => setBusy(false));
	};

	const toggleLan = () =>
		run(async () => {
			if (!status) return;
			const next = status.enabled
				? await api.lan.disable()
				: await api.lan.enable();
			setStatus(next);
			if (!next.enabled) setPairing(null);
			toast(
				next.enabled
					? `已开启局域网访问（端口 ${next.port ?? ""}）`
					: "已关闭局域网访问并断开设备",
			);
		});

	const createToken = () =>
		run(async () => {
			setPairing(await api.lan.createPairingToken({ ttlSeconds: 300 }));
			await loadStatus();
			toast("已生成一次性配对码（5 分钟内有效）");
		});

	const clearToken = () =>
		run(async () => {
			await api.lan.clearPairingToken();
			setPairing(null);
			await loadStatus();
			toast("已作废当前配对码");
		});

	const revokeSession = (id: string) =>
		run(async () => {
			await api.lan.revokeSession(id);
			await loadStatus();
			toast("已踢出该设备会话");
		});

	const revokeAll = () =>
		run(async () => {
			const res = await api.lan.revokeSessions();
			await loadStatus();
			toast(`已断开 ${res.revoked} 台已配对设备`);
		});

	return {
		status,
		pairing,
		busy,
		error,
		copyText,
		toggleLan,
		createToken,
		clearToken,
		revokeSession,
		revokeAll,
	};
}
