import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import {
	ON_DEMAND_MODULES,
	type OnDemandModuleId,
	isServerBackedOnDemandModule,
	loadOnDemandModuleSwitches,
	resolveServerModuleState,
	saveOnDemandModuleSwitch,
} from "../lib/on-demand-modules";
import { useToast } from "../lib/toast";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

/**
 * 按需故事模块开关卡片（Wave 3 零负担边界）：
 * 默认全部关闭，仅在用户手动启用后才加载对应功能分包并允许相关请求。
 */
export function NextSettingsModulesSection({
	onSwitchesChange,
}: {
	readonly onSwitchesChange?: (
		switches: Record<OnDemandModuleId, boolean>,
	) => void;
} = {}) {
	const toast = useToast();
	const { activeStoryId } = useNextShell();
	const [switches, setSwitches] = useState<Record<OnDemandModuleId, boolean>>(
		() => {
			const initial = loadOnDemandModuleSwitches();
			for (const mod of ON_DEMAND_MODULES) {
				if (isServerBackedOnDemandModule(mod.id)) initial[mod.id] = false;
			}
			return initial;
		},
	);
	const [busyId, setBusyId] = useState<OnDemandModuleId | null>(null);

	useEffect(() => {
		onSwitchesChange?.(switches);
	}, [switches, onSwitchesChange]);

	useEffect(() => {
		let cancelled = false;
		const applySwitches = (
			patch: Partial<Record<OnDemandModuleId, boolean>>,
		): void => {
			if (cancelled) return;
			setSwitches((prev) => {
				let changed = false;
				const next = { ...prev };
				for (const mod of ON_DEMAND_MODULES) {
					const value = patch[mod.id];
					if (value !== undefined && value !== prev[mod.id]) {
						next[mod.id] = value;
						changed = true;
					}
				}
				return changed ? next : prev;
			});
		};
		const request = activeStoryId
			? api.getStoryPlugins(activeStoryId).then((view) => {
					const patch: Partial<Record<OnDemandModuleId, boolean>> = {};
					for (const mod of ON_DEMAND_MODULES) {
						if (!isServerBackedOnDemandModule(mod.id)) continue;
						const state = resolveServerModuleState(mod.id, view.plugins);
						if (state !== "unknown") patch[mod.id] = state === "enabled";
					}
					applySwitches(patch);
				})
			: api.getGlobalPlugins().then((plugins) => {
					const patch: Partial<Record<OnDemandModuleId, boolean>> = {};
					for (const mod of ON_DEMAND_MODULES) {
						if (!isServerBackedOnDemandModule(mod.id)) continue;
						if (
							plugins?.switches !== undefined &&
							typeof plugins.switches[mod.id] === "boolean"
						) {
							patch[mod.id] = plugins.switches[mod.id] === true;
							continue;
						}
						const item = plugins?.plugins?.find(
							(plugin) => plugin.id === mod.id,
						);
						if (item !== undefined) patch[mod.id] = item.enabled === true;
					}
					applySwitches(patch);
				});
		request.catch(() => {
			// 读取失败时服务端托管模块保持关闭（fail-closed）；纯前端模块仍看本机开关。
		});
		return () => {
			cancelled = true;
		};
	}, [activeStoryId]);

	const readServerSwitch = useCallback(
		async (id: OnDemandModuleId): Promise<boolean | null> => {
			try {
				if (activeStoryId) {
					const view = await api.getStoryPlugins(activeStoryId);
					const state = resolveServerModuleState(id, view.plugins);
					return state === "unknown" ? null : state === "enabled";
				}
				const view = await api.getGlobalPlugins();
				if (typeof view?.switches?.[id] === "boolean") {
					return view.switches[id] === true;
				}
				const item = view?.plugins?.find((plugin) => plugin.id === id);
				return item === undefined ? null : item.enabled === true;
			} catch {
				return null;
			}
		},
		[activeStoryId],
	);

	const handleToggle = async (id: OnDemandModuleId, label: string) => {
		if (busyId !== null) return;
		const previousEnabled = switches[id] === true;
		const nextEnabled = !previousEnabled;
		setBusyId(id);
		try {
			if (isServerBackedOnDemandModule(id)) {
				await api.updateGlobalPlugins({ switches: { [id]: nextEnabled } });
				if (activeStoryId) {
					await api.updateStoryPlugins(activeStoryId, {
						switches: { [id]: nextEnabled },
					});
				}
				setSwitches((prev) => ({ ...prev, [id]: nextEnabled }));
			} else {
				const updated = saveOnDemandModuleSwitch(id, nextEnabled);
				setSwitches(updated);
			}
			toast(nextEnabled ? `已启用「${label}」` : `已停用「${label}」`);
		} catch (err) {
			const serverValue = isServerBackedOnDemandModule(id)
				? await readServerSwitch(id)
				: null;
			setSwitches((prev) => ({
				...prev,
				[id]: serverValue ?? previousEnabled,
			}));
			toast(err instanceof Error ? err.message : `保存「${label}」开关失败`);
		} finally {
			setBusyId(null);
		}
	};

	return (
		<section
			className="next-card next-stack"
			data-testid={NEXT_TESTIDS.settingsGroupModules}
		>
			<h2>按需故事模块</h2>
			<p className="next-muted">
				进阶模块默认关闭，停用时主舞台零额外分包、零额外接口请求；需要时随时开启。
			</p>
			<div className="next-stack">
				{ON_DEMAND_MODULES.map((mod) => {
					const enabled = switches[mod.id] === true;
					return (
						<div
							key={mod.id}
							className="next-row"
							style={{ justifyContent: "space-between", alignItems: "center" }}
						>
							<div className="next-stack" style={{ gap: "2px", flex: 1 }}>
								<strong>{mod.label}</strong>
								<span className="next-muted">{mod.description}</span>
							</div>
							<button
								type="button"
								role="switch"
								aria-checked={enabled}
								disabled={busyId === mod.id}
								className={enabled ? "next-btn next-btn-primary" : "next-btn"}
								data-testid={`${NEXT_TESTIDS.settingsModuleTogglePrefix}${mod.id}`}
								onClick={() => void handleToggle(mod.id, mod.label)}
							>
								{enabled ? "已开启" : "已关闭"}
							</button>
						</div>
					);
				})}
			</div>
		</section>
	);
}
