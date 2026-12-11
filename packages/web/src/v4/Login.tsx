import type { AuthMethodsView } from "@dramaticer/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { Mark } from "./Backdrop";
import { stage, travel } from "./stage";

type LoginTab = "password" | "pairing";

/**
 * 模块级单次配对去重表：防止 React StrictMode 二次挂载重复消费一次性配对码，
 * 同时让第二次挂载无缝复用同一请求并完成跳转或错误展示。
 */
const inflightPairAttempts = new Map<string, Promise<void>>();

function stripPairParamFromUrl(): void {
	if (typeof window === "undefined") return;
	try {
		const url = new URL(window.location.href);
		if (!url.searchParams.has("pair")) return;
		url.searchParams.delete("pair");
		const nextHref = `${url.pathname}${url.search}${url.hash}`;
		window.history.replaceState(window.history.state, "", nextHref);
	} catch {
		// 忽略非标准 URL 环境
	}
}

function redeemPairTokenOnce(token: string): Promise<void> {
	const existing = inflightPairAttempts.get(token);
	if (existing !== undefined) return existing;
	const request = api.lan.pair({ token });
	inflightPairAttempts.set(token, request);
	// 保留短窗口供 StrictMode 重挂复用，随后释放引用
	const cleanup = () => {
		if (typeof window !== "undefined") {
			window.setTimeout(() => {
				if (inflightPairAttempts.get(token) === request) {
					inflightPairAttempts.delete(token);
				}
			}, 5_000);
		}
	};
	request.then(cleanup, cleanup);
	return request;
}

function resolveNextTarget(nextParam: string | null): string {
	return nextParam?.startsWith("/") && !nextParam.startsWith("//")
		? nextParam
		: "/";
}

/** 登录页：同时支持服务端访问密码、局域网一次性配对码与扫码 `?pair=` 自动直登。 */
export function Login() {
	const navigate = useNavigate();
	const [searchParams] = useSearchParams();
	const [initialPair] = useState(() => (searchParams.get("pair") ?? "").trim());
	const nextTarget = resolveNextTarget(searchParams.get("next"));
	const [methods, setMethods] = useState<AuthMethodsView>({
		password: true,
		pairing: initialPair.length > 0,
	});
	const [tab, setTab] = useState<LoginTab>(
		initialPair.length > 0 ? "pairing" : "password",
	);
	const [password, setPassword] = useState("");
	const [pairToken, setPairToken] = useState(initialPair);
	const [error, setError] = useState<unknown>(null);
	const [pending, setPending] = useState(initialPair.length > 0);
	const [autoPairing, setAutoPairing] = useState(initialPair.length > 0);

	const completeLogin = useCallback(() => {
		stage.pulse(1.2);
		travel(nextTarget, () => navigate(nextTarget, { replace: true }));
	}, [navigate, nextTarget]);

	useEffect(() => {
		let cancelled = false;
		api.lan
			.getAuthMethods()
			.then((next) => {
				if (cancelled) return;
				setMethods(next);
				if (initialPair.length > 0) {
					setTab("pairing");
				} else if (!next.password && next.pairing) {
					setTab("pairing");
				}
			})
			.catch(() => {
				// 保持默认密码表单，兼容未开启配对的旧环境
			});
		return () => {
			cancelled = true;
		};
	}, [initialPair]);

	useEffect(() => {
		if (initialPair.length === 0) return;
		let cancelled = false;
		stripPairParamFromUrl();
		setPending(true);
		setAutoPairing(true);
		setError(null);
		redeemPairTokenOnce(initialPair)
			.then(() => {
				if (cancelled) return;
				completeLogin();
			})
			.catch((value: unknown) => {
				if (cancelled) return;
				setError(value);
				setPending(false);
				setAutoPairing(false);
			});
		return () => {
			cancelled = true;
		};
	}, [initialPair, completeLogin]);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setPending(true);
		setAutoPairing(false);
		setError(null);
		try {
			if (tab === "pairing") {
				await api.lan.pair({ token: pairToken.trim() });
			} else {
				await api.login(password);
			}
			completeLogin();
		} catch (value) {
			setError(value);
		} finally {
			setPending(false);
		}
	}

	const showTabs = methods.password && methods.pairing;

	return (
		<main className="login">
			<section className="login-card">
				<Mark size={56} />
				<h1>Dramaticer</h1>
				{showTabs ? (
					<div className="login-tabs" role="tablist" aria-label="登录方式">
						<button
							type="button"
							role="tab"
							aria-selected={tab === "pairing"}
							className={tab === "pairing" ? "btn sm gold" : "btn sm"}
							onClick={() => {
								setTab("pairing");
								setError(null);
							}}
						>
							局域网配对码
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={tab === "password"}
							className={tab === "password" ? "btn sm gold" : "btn sm"}
							onClick={() => {
								setTab("password");
								setError(null);
							}}
						>
							访问密码
						</button>
					</div>
				) : null}
				<form onSubmit={submit}>
					{tab === "pairing" ? (
						<>
							<label htmlFor="pair-token">一次性配对码</label>
							<input
								id="pair-token"
								type="text"
								autoComplete="one-time-code"
								placeholder="例如 XXXX-XXXX-XXXX-XXXX"
								value={pairToken}
								onChange={(event) => setPairToken(event.target.value)}
								required
							/>
						</>
					) : (
						<>
							<label htmlFor="password">访问密码</label>
							<input
								id="password"
								type="password"
								autoComplete="current-password"
								placeholder="输入密码"
								value={password}
								onChange={(event) => setPassword(event.target.value)}
								required
							/>
						</>
					)}
					<button type="submit" className="btn gold lg" disabled={pending}>
						{autoPairing
							? "正在扫码配对登录…"
							: pending
								? "验证中…"
								: tab === "pairing"
									? "配对登录"
									: "登录"}
					</button>
				</form>
				<ErrorNotice error={error} />
			</section>
		</main>
	);
}
