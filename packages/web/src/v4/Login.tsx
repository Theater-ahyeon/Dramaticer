import type { AuthMethodsView } from "@dramaticer/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { Mark } from "./Backdrop";
import { stage, travel } from "./stage";

type LoginTab = "password" | "pairing";

/** 登录页：同时支持服务端访问密码与局域网一次性配对码。 */
export function Login() {
	const navigate = useNavigate();
	const [searchParams] = useSearchParams();
	const initialPair = searchParams.get("pair") ?? "";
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
	const [pending, setPending] = useState(false);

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

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setPending(true);
		setError(null);
		try {
			if (tab === "pairing") {
				await api.lan.pair({ token: pairToken.trim() });
			} else {
				await api.login(password);
			}
			stage.pulse(1.2);
			const nextParam = searchParams.get("next");
			const target =
				nextParam?.startsWith("/") && !nextParam.startsWith("//")
					? nextParam
					: "/";
			travel(target, () => navigate(target, { replace: true }));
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
						{pending ? "验证中…" : tab === "pairing" ? "配对登录" : "登录"}
					</button>
				</form>
				<ErrorNotice error={error} />
			</section>
		</main>
	);
}
