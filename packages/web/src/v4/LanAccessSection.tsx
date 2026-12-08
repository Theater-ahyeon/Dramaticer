import type {
	LanAccessStatus,
	LanPairingTokenView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../api";
import { encodeQrMatrix, qrMatrixToSvgPath } from "./qr-svg";
import { errorText, useToast } from "./ui";

const QR_QUIET_ZONE = 4;

function OfflineQrCode({
	value,
	label,
	size = 152,
}: {
	readonly value: string;
	readonly label: string;
	readonly size?: number;
}) {
	const encoded = useMemo(() => {
		try {
			const matrix = encodeQrMatrix(value, "M");
			const viewSize = matrix.size + QR_QUIET_ZONE * 2;
			return {
				viewSize,
				pathD: qrMatrixToSvgPath(matrix, QR_QUIET_ZONE),
			};
		} catch {
			return null;
		}
	}, [value]);

	if (encoded === null) return null;

	return (
		<div
			data-testid="lan-qr-code"
			style={{
				display: "inline-flex",
				flexDirection: "column",
				alignItems: "center",
				gap: "6px",
				padding: "10px",
				borderRadius: "var(--r-md)",
				border: "1px solid var(--line)",
				background: "var(--sheet)",
				flexShrink: 0,
			}}
		>
			<svg
				viewBox={`0 0 ${encoded.viewSize} ${encoded.viewSize}`}
				width={size}
				height={size}
				role="img"
				aria-label={label}
				shapeRendering="crispEdges"
			>
				{/* 二维码本体必须保持白底黑块，跟随主题反色会扫不出来。 */}
				<rect
					width={encoded.viewSize}
					height={encoded.viewSize}
					fill="#ffffff"
				/>
				<path d={encoded.pathD} fill="#111111" />
			</svg>
			<span style={{ fontSize: "var(--t-xs)", color: "var(--muted)" }}>
				{label}
			</span>
		</div>
	);
}

export function LanAccessSection({
	initialStatus,
	initialError,
}: {
	readonly initialStatus?: LanAccessStatus | null;
	readonly initialError?: string | null;
} = {}) {
	const toast = useToast();
	const [status, setStatus] = useState<LanAccessStatus | null>(
		initialStatus ?? null,
	);
	const [tokenView, setTokenView] = useState<LanPairingTokenView | null>(null);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [forbidden, setForbidden] = useState(false);
	const [loading, setLoading] = useState(
		initialStatus === undefined && initialError === undefined,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(initialError ?? null);
	const [notice, setNotice] = useState<string | null>(null);
	const [confirmRevoke, setConfirmRevoke] = useState(false);

	useEffect(() => {
		if (tokenView === null) return;
		const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
		return () => window.clearInterval(timer);
	}, [tokenView]);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const next = await api.lan.getStatus();
			setStatus(next);
			setForbidden(false);
		} catch (value) {
			if (value instanceof ApiError && value.status === 403) {
				setForbidden(true);
				return;
			}
			setError(errorText(value));
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (initialStatus !== undefined || initialError !== undefined) return;
		void load();
	}, [load, initialStatus, initialError]);

	async function toggleLan(enable: boolean) {
		setBusy(true);
		setConfirmRevoke(false);
		setError(null);
		setNotice(null);
		try {
			const next = enable ? await api.lan.enable() : await api.lan.disable();
			setStatus(next);
			if (!enable) {
				setTokenView(null);
				setNotice("已关闭局域网访问，所有已配对设备连接均已断开。");
			} else {
				setNotice("已开启局域网访问。请生成一次性配对码供手机或平板登录。");
			}
		} catch (value) {
			setError(errorText(value));
		} finally {
			setBusy(false);
		}
	}

	async function mintToken() {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const created = await api.lan.createPairingToken({ ttlSeconds: 300 });
			setTokenView(created);
			await load();
		} catch (value) {
			setError(errorText(value));
		} finally {
			setBusy(false);
		}
	}

	async function clearToken() {
		setBusy(true);
		setError(null);
		try {
			await api.lan.clearPairingToken();
			setTokenView(null);
			setNotice("当前未使用的配对码已作废。");
			await load();
		} catch (value) {
			setError(errorText(value));
		} finally {
			setBusy(false);
		}
	}

	async function revokeSessions() {
		setBusy(true);
		setConfirmRevoke(false);
		setError(null);
		try {
			const result = await api.lan.revokeSessions();
			setNotice(`已断开 ${result.revoked} 台局域网设备的登录会话。`);
			await load();
		} catch (value) {
			setError(errorText(value));
		} finally {
			setBusy(false);
		}
	}

	async function copyText(text: string, label: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast(`已复制${label}`);
		} catch {
			setNotice(`请手动选中并复制${label}。`);
		}
	}

	if (forbidden) {
		return (
			<div className="card-block" data-section="lan-access">
				<h2>局域网访问</h2>
				<p className="muted">
					出于安全考虑，局域网开关与一次性配对码仅限在主机本机界面管理。
				</p>
			</div>
		);
	}

	return (
		<div className="card-block" data-section="lan-access">
			<h2>局域网访问（手机 / 平板配对）</h2>
			<p className="muted">
				默认关闭，仅限本机访问。开启后可在同一可信 Wi-Fi
				下用手机或平板打开，新设备必须使用 5 分钟单次配对码完成验证。
			</p>
			{error !== null ? (
				<div className="v4err" role="alert">
					<span>{error}</span>
					{status === null ? (
						<button
							type="button"
							className="btn ghost sm"
							style={{ marginInlineStart: 8 }}
							disabled={loading}
							onClick={() => void load()}
						>
							重试
						</button>
					) : null}
				</div>
			) : null}
			{notice !== null ? <p className="lan-notice">{notice}</p> : null}
			{status === null ? (
				loading ? (
					<p className="muted">读取状态中…</p>
				) : null
			) : (
				<div className="lan-panel">
					<div className="lan-status-row">
						<span className={status.enabled ? "lan-badge on" : "lan-badge"}>
							{status.enabled
								? `已开启（端口 ${status.port ?? "-"}）`
								: "已关闭（仅本机 127.0.0.1）"}
						</span>
						{status.mode !== "cli_host" ? (
							<button
								type="button"
								className={status.enabled ? "btn" : "btn gold"}
								disabled={busy}
								onClick={() => void toggleLan(!status.enabled)}
							>
								{status.enabled ? "关闭局域网访问" : "开启局域网访问"}
							</button>
						) : (
							<span className="muted">当前由启动参数 --host 托管监听</span>
						)}
					</div>

					{status.enabled ? (
						<>
							<div className="lan-urls">
								<strong>局域网访问地址：</strong>
								{status.urls.length > 0 ? (
									<div
										style={{
											display: "flex",
											flexWrap: "wrap",
											alignItems: "flex-start",
											gap: "16px",
											marginTop: "6px",
										}}
									>
										<ul style={{ flex: "1 1 240px", margin: 0 }}>
											{status.urls.map((url) => (
												<li key={url}>
													<code>{url}</code>
													<button
														type="button"
														className="btn sm"
														onClick={() => void copyText(url, "访问地址")}
													>
														复制
													</button>
												</li>
											))}
										</ul>
										{tokenView === null && status.urls[0] !== undefined ? (
											<OfflineQrCode
												value={status.urls[0]}
												label="手机扫码打开"
												size={132}
											/>
										) : null}
									</div>
								) : (
									<p className="muted">
										未检测到可用局域网 IPv4 地址（端口 {status.port} 已监听）。
									</p>
								)}
							</div>

							<div className="lan-actions">
								<button
									type="button"
									className="btn gold"
									disabled={busy}
									onClick={() => void mintToken()}
								>
									生成一次性配对码（5 分钟有效）
								</button>
								{confirmRevoke ? (
									<span
										className="inline-confirm"
										aria-label="确认断开全部已配对设备"
									>
										<button
											type="button"
											className="btn ghost sm"
											disabled={busy}
											onClick={() => setConfirmRevoke(false)}
										>
											取消
										</button>
										<button
											type="button"
											className="btn sm danger-text"
											disabled={busy}
											onClick={() => void revokeSessions()}
										>
											确认断开（{status.activeSessions}）
										</button>
									</span>
								) : (
									<button
										type="button"
										className="btn"
										disabled={busy || status.activeSessions === 0}
										onClick={() => setConfirmRevoke(true)}
									>
										断开全部已配对设备（{status.activeSessions}）
									</button>
								)}
							</div>

							{tokenView !== null ? (
								(() => {
									const remainSec = Math.max(
										0,
										Math.ceil((Date.parse(tokenView.expiresAt) - nowMs) / 1000),
									);
									const expired = remainSec <= 0;
									return (
										<div
											className="lan-token-box"
											data-testid="lan-pairing-token"
										>
											<div className="lan-token-head">
												<span>
													{expired
														? "配对码已过期，请重新生成"
														: "一次性配对码（用后立即失效）"}
												</span>
												<span className="muted">
													{expired
														? "已失效"
														: `剩余 ${Math.floor(remainSec / 60)}:${String(remainSec % 60).padStart(2, "0")}`}
												</span>
											</div>
											<div className="lan-token-code">
												<code>{tokenView.token}</code>
												<button
													type="button"
													className="btn sm"
													onClick={() =>
														void copyText(tokenView.token, "配对码")
													}
												>
													复制配对码
												</button>
												<button
													type="button"
													className="btn sm"
													disabled={busy}
													onClick={() => void clearToken()}
												>
													作废
												</button>
											</div>
											{tokenView.pairUrl !== null ? (
												<div
													className="lan-pair-link"
													style={{
														display: "flex",
														flexWrap: "wrap",
														alignItems: "center",
														gap: "14px",
														marginTop: "10px",
													}}
												>
													{!expired ? (
														<OfflineQrCode
															value={tokenView.pairUrl}
															label="手机扫码直连配对"
															size={156}
														/>
													) : null}
													<div
														style={{
															display: "flex",
															flexDirection: "column",
															gap: "6px",
															flex: "1 1 220px",
															minWidth: 0,
														}}
													>
														<span className="muted">直连配对链接：</span>
														<code style={{ wordBreak: "break-all" }}>
															{tokenView.pairUrl}
														</code>
														<div>
															<button
																type="button"
																className="btn sm"
																onClick={() =>
																	void copyText(
																		tokenView.pairUrl ?? "",
																		"配对链接",
																	)
																}
															>
																复制链接
															</button>
														</div>
													</div>
												</div>
											) : null}
										</div>
									);
								})()
							) : status.activeTokenExpiresAt !== null ? (
								<p className="muted">
									当前存在 1 枚生效中的配对码（有效期至{" "}
									{new Date(status.activeTokenExpiresAt).toLocaleTimeString()}
									，明文仅生成时展示一次）。
									<button
										type="button"
										className="btn sm"
										disabled={busy}
										onClick={() => void clearToken()}
									>
										立即作废
									</button>
								</p>
							) : null}
						</>
					) : null}
				</div>
			)}
		</div>
	);
}
