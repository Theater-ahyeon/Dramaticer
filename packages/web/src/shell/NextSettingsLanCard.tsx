import { ErrorNotice } from "../components/ErrorNotice";
import { formatLanMode, useLanPairingCard } from "./lan-card-helpers";
import { NEXT_TESTIDS } from "./testids";

/** 局域网联机与一次性配对码管理卡片（仅宿主机回环可管理）。 */
export function NextSettingsLanCard() {
	const {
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
	} = useLanPairingCard();
	const sessions = status?.sessions ?? [];

	return (
		<section
			className="next-card next-stack"
			data-testid={NEXT_TESTIDS.lanCard}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div>
					<h2 style={{ margin: 0 }}>局域网联机配对</h2>
					<p className="next-muted" style={{ margin: 0 }}>
						同一 Wi-Fi 下手机或平板可通过一次性配对码接入，默认关闭。
					</p>
				</div>
				<span
					className={
						status?.enabled ? "next-badge next-badge-accent" : "next-badge"
					}
					data-testid={NEXT_TESTIDS.lanStatusBadge}
				>
					{formatLanMode(status)}
				</span>
			</div>
			<ErrorNotice error={error} />
			{status !== null && !status.canManage ? (
				<p className="next-muted" style={{ margin: 0 }}>
					局域网开关、配对码与设备会话管理仅限在宿主机本机（127.0.0.1）访问。
				</p>
			) : null}
			{status?.canManage ? (
				<>
					<div className="next-row">
						<button
							type="button"
							className={
								status.enabled ? "next-btn" : "next-btn next-btn-primary"
							}
							disabled={busy || status.mode === "cli_host"}
							data-testid={NEXT_TESTIDS.lanToggleBtn}
							onClick={toggleLan}
						>
							{status.enabled ? "关闭局域网访问" : "开启局域网访问"}
						</button>
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busy || !status.enabled}
							data-testid={NEXT_TESTIDS.lanGenTokenBtn}
							onClick={createToken}
						>
							生成一次性配对码
						</button>
						{pairing || status.activeTokenExpiresAt ? (
							<button
								type="button"
								className="next-btn next-btn-ghost"
								disabled={busy}
								data-testid={NEXT_TESTIDS.lanClearTokenBtn}
								onClick={clearToken}
							>
								作废配对码
							</button>
						) : null}
					</div>
					{status.enabled && status.urls.length > 0 ? (
						<div className="next-stack" data-testid={NEXT_TESTIDS.lanUrlsList}>
							<strong>局域网访问地址</strong>
							{status.urls.map((url) => (
								<div key={url} className="next-row">
									<code>{url}</code>
									<button
										type="button"
										className="next-btn"
										onClick={() => copyText("局域网地址", url)}
									>
										复制地址
									</button>
								</div>
							))}
						</div>
					) : null}
					{pairing ? (
						<div className="next-archive-preview">
							<div
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<strong>一次性配对码（单次使用后立即失效）</strong>
								<span className="next-muted">
									有效期至 {new Date(pairing.expiresAt).toLocaleTimeString()}
								</span>
							</div>
							<div className="next-row">
								<code
									style={{ fontSize: "var(--t-lg)", fontWeight: 700 }}
									data-testid={NEXT_TESTIDS.lanTokenCode}
								>
									{pairing.token}
								</code>
								<button
									type="button"
									className="next-btn"
									onClick={() => copyText("配对码", pairing.token)}
								>
									复制配对码
								</button>
							</div>
							{pairing.pairUrl ? (
								<div className="next-row">
									<code data-testid={NEXT_TESTIDS.lanPairUrl}>
										{pairing.pairUrl}
									</code>
									<button
										type="button"
										className="next-btn"
										onClick={() =>
											copyText("配对链接", pairing.pairUrl as string)
										}
									>
										复制配对链接
									</button>
								</div>
							) : null}
							{pairing.androidDeepLink ? (
								<div className="next-row">
									<span className="next-muted">Android 直连：</span>
									<code>{pairing.androidDeepLink}</code>
								</div>
							) : null}
						</div>
					) : null}
					<div
						className="next-stack"
						data-testid={NEXT_TESTIDS.lanSessionsList}
					>
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>已配对设备会话（{sessions.length}）</strong>
							{sessions.length > 0 ? (
								<button
									type="button"
									className="next-btn next-btn-ghost"
									disabled={busy}
									data-testid={NEXT_TESTIDS.lanRevokeAllBtn}
									onClick={revokeAll}
								>
									全部断开
								</button>
							) : null}
						</div>
						{sessions.length === 0 ? (
							<span className="next-muted">暂无已配对的局域网设备。</span>
						) : (
							sessions.map((s) => (
								<div
									key={s.id}
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<span>
										<strong>{s.deviceName || "未命名设备"}</strong>{" "}
										<span className="next-muted">
											· {s.ip} · 最近活跃{" "}
											{new Date(s.lastSeenAt).toLocaleString()}
										</span>
									</span>
									<button
										type="button"
										className="next-btn"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.lanRevokeSessionPrefix}${s.id}`}
										onClick={() => revokeSession(s.id)}
									>
										撤销
									</button>
								</div>
							))
						)}
					</div>
				</>
			) : null}
		</section>
	);
}
