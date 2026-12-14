import type { StorySandboxView } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

/** 当前故事的楼层渲染器：读取真实安装状态，切换与安装均写回服务端。 */
export function NextSettingsRenderersSection({
	storyId,
}: {
	readonly storyId: string;
}) {
	const toast = useToast();
	const [view, setView] = useState<StorySandboxView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setView(null);
		setError(null);
		api
			.getStorySandbox(storyId)
			.then((next) => {
				if (!cancelled) setView(next);
			})
			.catch((err: unknown) => {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "读取楼层渲染器失败");
				}
			});
		return () => {
			cancelled = true;
		};
	}, [storyId]);

	const toggle = async (id: string, enabled: boolean) => {
		setBusy(true);
		setError(null);
		try {
			setView(await api.setFloorRendererEnabled(storyId, id, enabled));
			toast(enabled ? "已启用楼层渲染器" : "已停用楼层渲染器");
		} catch (err) {
			setError(err instanceof Error ? err.message : "切换楼层渲染器失败");
		} finally {
			setBusy(false);
		}
	};

	const install = async (file: File) => {
		setBusy(true);
		setError(null);
		try {
			const plugin: unknown = JSON.parse(await file.text());
			setView(await api.installFloorRenderer(storyId, plugin));
			toast("已安装楼层渲染器");
		} catch (err) {
			setError(err instanceof Error ? err.message : "安装楼层渲染器失败");
		} finally {
			setBusy(false);
		}
	};

	return (
		<section
			className="next-card next-stack"
			data-testid={NEXT_TESTIDS.settingsGroupRenderers}
		>
			<h2>当前故事楼层渲染器</h2>
			<p className="next-muted">
				卡片美化正则会改写正文显示；关闭后保留原文。安装 JSON
				仅对当前故事生效，所需权限会显示在下方。
			</p>
			{error ? <p role="alert">{error}</p> : null}
			{view === null ? (
				<p className="next-muted">正在读取楼层渲染器…</p>
			) : (
				<div className="next-stack">
					{view.renderers.map((renderer) => (
						<div
							key={renderer.id}
							className="next-row"
							style={{ justifyContent: "space-between", alignItems: "center" }}
						>
							<div className="next-stack" style={{ gap: "2px", flex: 1 }}>
								<strong>{renderer.name}</strong>
								<span className="next-muted">
									{renderer.plugin} · {renderer.id}
									{renderer.permissions.length > 0
										? ` · 权限：${renderer.permissions.join("、")}`
										: " · 无额外权限"}
								</span>
							</div>
							<button
								type="button"
								role="switch"
								aria-label={renderer.name}
								aria-checked={renderer.enabled}
								disabled={busy}
								className={
									renderer.enabled ? "next-btn next-btn-primary" : "next-btn"
								}
								data-testid={`${NEXT_TESTIDS.settingsRendererTogglePrefix}${renderer.id}`}
								onClick={() => void toggle(renderer.id, !renderer.enabled)}
							>
								{renderer.enabled ? "已开启" : "已关闭"}
							</button>
						</div>
					))}
					{view.renderers.length === 0 ? (
						<p className="next-muted">当前故事没有安装楼层渲染器。</p>
					) : null}
					<label className="next-btn">
						安装楼层渲染器 JSON
						<input
							type="file"
							accept=".json,application/json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.settingsRendererInstallInput}
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = "";
								if (file) void install(file);
							}}
						/>
					</label>
				</div>
			)}
		</section>
	);
}
