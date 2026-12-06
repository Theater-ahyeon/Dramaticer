import type {
	GlobalPluginsView,
	StoryPluginConflictErrorDetails,
	StoryPluginItemView,
	StoryPluginProfileId,
	StoryPluginsView,
	UpdateStoryPluginsRequest,
} from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { ApiError, api } from "../api";
import { Sw, errorText, useToast } from "./ui";

const LazyVisualStageConsolePanel = lazy(() =>
	import("./VisualStageConsolePanel").then((mod) => ({
		default: mod.VisualStageConsolePanel,
	})),
);

function originLabel(origin: StoryPluginItemView["origin"]): string {
	switch (origin) {
		case "native":
			return "原生能力";
		case "compat":
			return "兼容扩展";
		case "community":
			return "社区扩展";
	}
}

function exclusivityLabel(
	exclusivity: StoryPluginItemView["exclusivity"],
): string {
	return exclusivity === "exclusive" ? "同组互斥" : "可叠加";
}

function extractConflictDetails(
	error: unknown,
): StoryPluginConflictErrorDetails | null {
	if (!(error instanceof ApiError) || error.status !== 409) {
		return null;
	}
	const details = error.body.details as
		| Partial<StoryPluginConflictErrorDetails>
		| undefined;
	if (
		!details ||
		!Array.isArray(details.conflicts) ||
		!Array.isArray(details.suggestions)
	) {
		return null;
	}
	return {
		conflicts: details.conflicts,
		suggestions: details.suggestions,
	};
}

/**
 * 故事级 Cordis 插件控制台（`Prefs?tab=feat`）：
 * - 4 套开箱预设组合一键切换
 * - 按能力组排布插件开关与来源/作用域标签（L1 严格纯中文，不暴露英文内部标识）
 * - 互斥冲突横幅 + 一键切换建议
 * - `lore_entries` 一键迁入原生世界库
 * - 视觉舞台按需懒加载挂载（默认关闭时不请求任何生图模块或数据）
 */
export function PluginConsole({ storyId }: { readonly storyId: string }) {
	const toast = useToast();
	const [view, setView] = useState<StoryPluginsView | null>(null);
	const [globalView, setGlobalView] = useState<GlobalPluginsView | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [conflict, setConflict] =
		useState<StoryPluginConflictErrorDetails | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [migrating, setMigrating] = useState(false);
	const queueRef = useRef<Promise<void>>(Promise.resolve());
	const inFlightCountRef = useRef(0);
	const pendingSwitchesRef = useRef<Map<string, boolean>>(new Map());
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const load = useCallback(async () => {
		try {
			const [next, nextGlobal] = await Promise.all([
				api.getStoryPlugins(storyId),
				api.getGlobalPlugins().catch(() => null),
			]);
			if (mountedRef.current) {
				setView(next);
				if (nextGlobal !== null) setGlobalView(nextGlobal);
				setLoadError(null);
			}
		} catch (error) {
			if (mountedRef.current) {
				setLoadError(errorText(error));
			}
		}
	}, [storyId]);

	useEffect(() => {
		pendingSwitchesRef.current.clear();
		void load();
	}, [load]);

	const applyUpdate = (
		request: UpdateStoryPluginsRequest,
		notice?: string,
		onSettled?: () => void,
	) => {
		inFlightCountRef.current += 1;
		setBusy(true);
		const run = async () => {
			if (mountedRef.current) setActionError(null);
			try {
				const updated = await api.updateStoryPlugins(storyId, request);
				if (mountedRef.current) {
					setView(updated);
					setConflict(null);
					if (notice) toast(notice);
				}
			} catch (error) {
				if (mountedRef.current) {
					const details = extractConflictDetails(error);
					if (details !== null) {
						setConflict(details);
						toast("存在互斥能力冲突，请查看顶部的切换建议");
						requestAnimationFrame(() => {
							document
								.querySelector(".plugin-conflict-banner, [role='alert']")
								?.scrollIntoView({ behavior: "smooth", block: "center" });
						});
					} else {
						setActionError(errorText(error));
					}
				}
			} finally {
				onSettled?.();
				inFlightCountRef.current -= 1;
				if (mountedRef.current && inFlightCountRef.current === 0) {
					setBusy(false);
				}
			}
		};
		const next = queueRef.current.then(run, run);
		queueRef.current = next;
		return next;
	};

	const selectProfile = (profileId: StoryPluginProfileId, title: string) => {
		pendingSwitchesRef.current.clear();
		void applyUpdate({ profileId }, `已切换为「${title}」`);
	};

	const togglePlugin = (item: StoryPluginItemView) => {
		const currentEnabled =
			pendingSwitchesRef.current.get(item.id) ?? item.enabled;
		const nextEnabled = !currentEnabled;
		pendingSwitchesRef.current.set(item.id, nextEnabled);
		void applyUpdate(
			{ switches: { [item.id]: nextEnabled } },
			`${nextEnabled ? "已开启" : "已停用（保留既有数据）"}「${item.title}」`,
			() => {
				if (pendingSwitchesRef.current.get(item.id) === nextEnabled) {
					pendingSwitchesRef.current.delete(item.id);
				}
			},
		);
	};

	const toggleGapPass = (nextEnabled: boolean) => {
		void applyUpdate(
			{ options: { "native.memory-scene": { gapPassEnabled: nextEnabled } } },
			nextEnabled ? "已开启间隙合并调用" : "已恢复分步间隙任务",
		);
	};

	const runLoreMigration = async () => {
		if (migrating || busy) return;
		setMigrating(true);
		setActionError(null);
		try {
			const result = await api.migrateStoryLore(storyId);
			await load();
			toast(
				`已迁入 ${result.migratedNow} 条既有设定（实体 ${result.entitiesUpserted}、文风 ${result.writingEntriesAdded}、世界公理 ${result.axiomsStaged}）`,
			);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setMigrating(false);
		}
	};

	if (loadError !== null && view === null) {
		return <div className="v4err">{loadError}</div>;
	}
	if (view === null) {
		return <p className="muted">正在读取能力组合…</p>;
	}

	const storyPlugins = view.plugins.filter((item) => item.scope === "story");
	const globalPlugins =
		globalView?.plugins ??
		view.plugins.filter((item) => item.scope === "global");
	const toggleGlobalPlugin = async (item: StoryPluginItemView) => {
		setBusy(true);
		setActionError(null);
		try {
			const updated = await api.updateGlobalPlugins({
				switches: { [item.id]: !item.enabled },
			});
			if (mountedRef.current) {
				setGlobalView(updated);
				toast(
					updated.switches[item.id]
						? `已全局启用「${item.title}」`
						: `已全局停用「${item.title}」`,
				);
			}
			await load();
		} catch (error) {
			if (mountedRef.current) setActionError(errorText(error));
		} finally {
			if (mountedRef.current) setBusy(false);
		}
	};
	const grouped = new Map<
		string,
		{ label: string; items: StoryPluginItemView[] }
	>();
	for (const plugin of storyPlugins) {
		const existing = grouped.get(plugin.capabilityGroup);
		if (existing) {
			existing.items.push(plugin);
		} else {
			grouped.set(plugin.capabilityGroup, {
				label: plugin.capabilityGroupLabel,
				items: [plugin],
			});
		}
	}

	const visualStageEnabled = view.plugins.some(
		(item) => item.id === "native.visual-stage" && item.enabled,
	);
	const memorySceneOpts = view.options["native.memory-scene"] ?? {};
	const gapPassChecked = memorySceneOpts.gapPassEnabled === true;

	return (
		<section className="plugin-console" aria-label="能力组合与扩展">
			<div className="grp">
				<h2>预设组合方案</h2>
				<div className="plugin-profile-grid">
					{view.profiles.map((profile) => {
						const active = view.profileId === profile.id;
						return (
							<button
								key={profile.id}
								type="button"
								className={active ? "btn" : "btn ghost"}
								data-profile-id={profile.id}
								aria-pressed={active}
								disabled={busy}
								onClick={() => selectProfile(profile.id, profile.title)}
							>
								<span>
									{profile.title}
									{profile.recommended ? "（推荐）" : ""}
								</span>
							</button>
						);
					})}
				</div>
				{view.profiles
					.filter((profile) => profile.id === view.profileId)
					.map((profile) => (
						<p key={profile.id} className="muted">
							当前方案：{profile.title} — {profile.description}
						</p>
					))}
			</div>

			{conflict !== null ? (
				<div
					className="v4err"
					role="alert"
					data-testid="plugin-conflict-banner"
				>
					<strong>无法保存该能力组合：</strong>
					<ul>
						{conflict.conflicts.map((item) => (
							<li key={`${item.kind}-${item.pluginIds.join("-")}`}>
								{item.message}
							</li>
						))}
					</ul>
					{conflict.suggestions.length > 0 ? (
						<div className="plan-toolbar">
							{conflict.suggestions.map((suggestion) => (
								<button
									key={suggestion.id}
									type="button"
									className="btn sm"
									disabled={busy}
									title={suggestion.description}
									onClick={() =>
										void applyUpdate(
											suggestion.patch,
											`已应用建议：${suggestion.label}`,
										)
									}
								>
									{suggestion.label}
								</button>
							))}
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setConflict(null)}
							>
								知道了
							</button>
						</div>
					) : null}
				</div>
			) : null}

			{actionError !== null ? <div className="v4err">{actionError}</div> : null}

			{view.loreMigration.pendingCount > 0 ? (
				<div className="card-block" data-testid="lore-migration-banner">
					<h3>既有卡设定待迁移</h3>
					<p className="muted">
						本故事尚有 {view.loreMigration.pendingCount}{" "}
						条导入的旧设定未迁入原生世界图谱（已迁移{" "}
						{view.loreMigration.migratedCount}{" "}
						条）。迁移后可直接使用原生世界库且不会与旧条目重复注入。
					</p>
					<button
						type="button"
						className="btn sm"
						disabled={migrating || busy}
						onClick={() => void runLoreMigration()}
					>
						{migrating ? "正在迁移…" : "将既有设定迁入原生世界库"}
					</button>
				</div>
			) : null}

			{[...grouped.entries()].map(([groupKey, group]) => (
				<div className="grp" key={groupKey}>
					<h2>{group.label}</h2>
					{group.items.map((item) => (
						<div className="dial" key={item.id} data-plugin-id={item.id}>
							<div>
								<h3>
									{item.title}
									<span className="ledger-tag">{originLabel(item.origin)}</span>
									<span className="ledger-tag">
										{exclusivityLabel(item.exclusivity)}
									</span>
								</h3>
								<p>{item.description}</p>
								{item.id === "native.memory-scene" && item.enabled ? (
									<label className="settings-check">
										<input
											type="checkbox"
											checked={gapPassChecked}
											disabled={busy}
											onChange={(event) => toggleGapPass(event.target.checked)}
										/>
										<span>用一次合并调用代替几个独立后台任务</span>
									</label>
								) : null}
							</div>
							<Sw
								label={item.title}
								checked={item.enabled}
								onChange={() => togglePlugin(item)}
							/>
						</div>
					))}
				</div>
			))}

			{globalPlugins.length > 0 ? (
				<div className="grp">
					<h2>全局能力（跨故事共用）</h2>
					{globalPlugins.map((item) => (
						<div className="dial" key={item.id} data-plugin-id={item.id}>
							<div>
								<h3>
									{item.title}
									<span className="ledger-tag">{originLabel(item.origin)}</span>
									<span className="ledger-tag">全局能力</span>
								</h3>
								<p>{item.description}</p>
							</div>
							<Sw
								label={item.title}
								checked={item.enabled}
								onChange={() => void toggleGlobalPlugin(item)}
							/>
						</div>
					))}
				</div>
			) : null}

			{visualStageEnabled ? (
				<div className="grp">
					<h2>视觉舞台配置</h2>
					<Suspense fallback={<p className="muted">正在加载视觉舞台配置…</p>}>
						<LazyVisualStageConsolePanel storyId={storyId} />
					</Suspense>
				</div>
			) : null}
		</section>
	);
}
