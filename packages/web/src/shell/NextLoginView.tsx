import type { AuthMethodsView } from "@dramaticer/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";

/** 新壳独立登录页（零 v4 依赖，D2 合规）。 */
export function NextLoginView() {
	const navigate = useNavigate();
	const [searchParams] = useSearchParams();
	const nextPath = searchParams.get("next") || "/?ui=next";
	const [methods, setMethods] = useState<AuthMethodsView>({
		password: true,
		pairing: false,
	});
	const [password, setPassword] = useState("");
	const [pairToken, setPairToken] = useState(
		(searchParams.get("pair") ?? "").trim(),
	);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<unknown>(null);

	useEffect(() => {
		let cancelled = false;
		api.lan
			.getAuthMethods()
			.then((res) => {
				if (!cancelled) setMethods(res);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		if (pending) return;
		setPending(true);
		setError(null);
		try {
			if (pairToken.trim()) {
				await api.lan.pair({ token: pairToken.trim() });
			} else {
				await api.login(password);
			}
			navigate(nextPath, { replace: true });
		} catch (err) {
			setError(err);
		} finally {
			setPending(false);
		}
	};

	return (
		<main
			className="next-page"
			style={{ maxWidth: "440px", paddingTop: "12vh" }}
		>
			<form
				className="next-card next-stack"
				onSubmit={(e) => void handleSubmit(e)}
			>
				<h1 className="next-page-title">登录 Dramaticer</h1>
				<ErrorNotice error={error} />
				{methods.password ? (
					<label className="next-stack">
						<span className="next-muted">访问密码</span>
						<input
							type="password"
							className="next-input"
							value={password}
							onChange={(event) => setPassword(event.target.value)}
						/>
					</label>
				) : null}
				{methods.pairing ? (
					<label className="next-stack">
						<span className="next-muted">一次性配对码（可选）</span>
						<input
							type="text"
							className="next-input"
							value={pairToken}
							onChange={(event) => setPairToken(event.target.value)}
						/>
					</label>
				) : null}
				<button
					type="submit"
					className="next-btn next-btn-primary"
					disabled={pending}
				>
					{pending ? "登录中…" : "登录"}
				</button>
			</form>
		</main>
	);
}
