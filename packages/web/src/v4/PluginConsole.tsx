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

const PROFILE_DISPLAY: Readonly<
	Record<
		StoryPluginProfileId,
		{ readonly title: string; readonly description: string }
	>
> = {
	"next-gen-native": {
		title: "原生模式",
		description: "使用原生世界图谱、自动记忆与剧情走向（推荐）。",
	},
	"native-brain-card-ui": {
		title: "原生 + 原卡界面",
		description: "保留原生记忆与世界设定，同时启用角色卡自带界面渲染。",
	},
	"minimalist-pure-write": {
		title: "极简模式",
		description: "仅保留基础设定与写作控制，关闭后台记忆与剧情推演。",
	},
	"full-st-verbatim": {
		title: "酒馆兼容模式",
		description: "仅对本故事开启原样世界书、预设、变量与前端渲染。",
	},
};

const PLUGIN_DESC_OVERRIDE: Readonly<Record<string, string>> = {
	"native.stage-panel": "安全展示角色状态卡片与自定义信息区块。",
	"compat.st-importer": "导入角色卡、世界书、预设与聊天记录。",
	"compat.st-mvu": "兼容角色卡变量更新规则，可与原生记忆同时开启。",
	"compat.st-card-sandbox": "隔离运行角色卡自带前端美化与楼层渲染。",
};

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

/** 全局扩展模块开关区：归属「全局设置 → 创作资产库」，不混入单个故事设置。 */
export function GlobalPluginsSection() {
	const toast = useToast();
	const [globalView, setGlobalView] = useState<GlobalPluginsView | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		api
			.getGlobalPlugins()
			.then((res) => {
				if (alive) setGlobalView(res);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	const items = (globalView?.plugins ?? []).filter((p) => p.scope === "global");
	if (items.length === 0) return null;

	const toggle = async (item: GlobalPluginsView["plugins"][number]) => {
		const nextEnabled = !item.enabled;
		setBusyId(item.id);
		// 乐观更新
		setGlobalView((cur) =>
			cur === null
				? cur
				: {
						...cur,
						plugins: cur.plugins.map((p) =>
							p.id === item.id ? { ...p, enabled: nextEnabled } : p,
						),
					},
		);
		try {
			const updated = await api.updateGlobalPlugins({
				switches: { [item.id]: nextEnabled },
			});
			setGlobalView(updated);
			toast(
				nextEnabled
					? `已启用全局模块「${item.title}」`
					: `已停用全局模块「${item.title}」`,
			);
		} catch (error) {
			setGlobalView((cur) =>
				cur === null
					? cur
					: {
							...cur,
							plugins: cur.plugins.map((p) =>
								p.id === item.id ? { ...p, enabled: item.enabled } : p,
							),
						},
			);
			toast(errorText(error));
		} finally {
			setBusyId(null);
		}
	};

	return (
		<div className="gs-subblock" data-testid="global-plugins-section">
			<h3>全局扩展模块</h3>
			<p className="muted">跨所有故事共用的基础能力开关。</p>
			<div className="grp">
				{items.map((item) => (
					<div className="dial" key={item.id} data-plugin-id={item.id}>
						<div>
							<h3>{item.title}</h3>
							<p>{PLUGIN_DESC_OVERRIDE[item.id] ?? item.description}</p>
						</div>
						<Sw
							label={item.title}
							checked={item.enabled}
							disabled={busyId === item.id}
							onChange={() => void toggle(item)}
						/>
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * 故事级运行时模式与模块控制台：
 * - 第一层：4 套开箱运行模式一键切换
 * - 第二层：按模块微调（仅本故事作用域，不含全局模块）
 */
export function PluginConsole({
	storyId,
	modeOnly = false,
}: {
	readonly storyId: string;
	readonly modeOnly?: boolean;
}) {
	const toast = useToast();
	const [view, setView] = useState<StoryPluginsView | null>(null);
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
			const next = await api.getStoryPlugins(storyId);
			if (mountedRef.current) {
				setView(next);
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
		return (
			<div className="v4err" role="alert">
				<span>{loadError}</span>
				<button
					type="button"
					className="btn ghost sm"
					style={{ marginInlineStart: 8 }}
					onClick={() => void load()}
				>
					重试
				</button>
			</div>
		);
	}
	if (view === null) {
		return <p className="muted">正在读取能力组合…</p>;
	}

	const storyPlugins = view.plugins.filter((item) => item.scope === "story");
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

	return (
		<section className="plugin-console" aria-label="能力组合与扩展">
			<div className="grp">
				<h2>运行模式</h2>
				<div className="plugin-profile-grid">
					{view.profiles.map((profile) => {
						const active = view.profileId === profile.id;
						const display = PROFILE_DISPLAY[profile.id] ?? {
							title: profile.title,
							description: profile.description,
						};
						return (
							<button
								key={profile.id}
								type="button"
								className={active ? "btn" : "btn ghost"}
								data-profile-id={profile.id}
								aria-pressed={active}
								disabled={busy}
								onClick={() => selectProfile(profile.id, display.title)}
							>
								<span>
									{display.title}
									{profile.recommended ? "（推荐）" : ""}
								</span>
							</button>
						);
					})}
				</div>
				{view.profiles
					.filter((profile) => profile.id === view.profileId)
					.map((profile) => {
						const display = PROFILE_DISPLAY[profile.id] ?? {
							title: profile.title,
							description: profile.description,
						};
						return (
							<p key={profile.id} className="muted">
								当前模式：{display.title} — {display.description}
							</p>
						);
					})}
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

			{actionError !== null ? (
				<div className="v4err" role="alert">
					<span>{actionError}</span>
					<button
						type="button"
						className="btn ghost sm"
						style={{ marginInlineStart: 8 }}
						onClick={() => {
							setActionError(null);
							void load();
						}}
					>
						重试
					</button>
				</div>
			) : null}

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

			{modeOnly ? null : (
				<details className="plugin-advanced">
					<summary>高级设置（按模块微调）</summary>
					<div className="plugin-advanced-body">
						{[...grouped.entries()].map(([groupKey, group]) => (
							<div className="grp" key={groupKey}>
								<h2>{group.label}</h2>
								{group.items.map((item) => (
									<div className="dial" key={item.id} data-plugin-id={item.id}>
										<div>
											<h3>
												{item.title}
												{item.origin === "compat" ? (
													<span className="ledger-tag">兼容</span>
												) : item.origin === "community" ? (
													<span className="ledger-tag">扩展</span>
												) : null}
											</h3>
											<p>{PLUGIN_DESC_OVERRIDE[item.id] ?? item.description}</p>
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
					</div>
				</details>
			)}

			{!modeOnly && visualStageEnabled ? (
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
