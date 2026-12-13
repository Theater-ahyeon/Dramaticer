import { useEffect, useState } from "react";
import { api } from "../api";
import {
	ON_DEMAND_MODULES,
	type OnDemandModuleId,
	hasExplicitOnDemandModuleSwitch,
	isServerBackedOnDemandModule,
	loadOnDemandModuleSwitches,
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
		() => loadOnDemandModuleSwitches(),
	);
	const [busyId, setBusyId] = useState<OnDemandModuleId | null>(null);

	useEffect(() => {
		onSwitchesChange?.(switches);
	}, [switches, onSwitchesChange]);

	useEffect(() => {
		let cancelled = false;
		api
			.getGlobalPlugins()
			.then((plugins) => {
				if (cancelled || !plugins?.switches) return;
				setSwitches((prev) => {
					const next = { ...prev };
					for (const mod of ON_DEMAND_MODULES) {
						if (
							!hasExplicitOnDemandModuleSwitch(mod.id) &&
							mod.id in plugins.switches
						) {
							next[mod.id] = plugins.switches[mod.id] === true;
						}
					}
					return next;
				});
			})
			.catch(() => {
				// 离线或无服务端桩时保留本地持久化状态
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const handleToggle = async (id: OnDemandModuleId, label: string) => {
		if (busyId !== null) return;
		const nextEnabled = !switches[id];
		setBusyId(id);
		const updated = saveOnDemandModuleSwitch(id, nextEnabled);
		setSwitches(updated);
		try {
			if (isServerBackedOnDemandModule(id)) {
				await api
					.updateGlobalPlugins({ switches: { [id]: nextEnabled } })
					.catch(() => {});
				if (activeStoryId) {
					await api
						.updateStoryPlugins(activeStoryId, {
							switches: { [id]: nextEnabled },
						})
						.catch(() => {});
				}
			}
			toast(nextEnabled ? `已启用「${label}」` : `已停用「${label}」`);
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
