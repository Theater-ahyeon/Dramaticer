import {
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	type SandboxBridgeCapability,
	type StorySandboxView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { describeSandboxCapability } from "../sandbox/sandbox-diagnostics";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";

export async function saveStoryCardPermission(
	storyId: string,
	capability: SandboxBridgeCapability,
	granted: boolean,
): Promise<string> {
	const saved = await api.updateSandboxCapability(storyId, capability, granted);
	if (
		saved.storyId !== storyId ||
		saved.grantedCapabilities.includes(capability) !== granted
	) {
		throw new Error("权限未按预期保存，请重新读取");
	}
	return `${granted ? "已授权" : "已撤回"} · ${describeSandboxCapability(capability)}`;
}

interface CardPermissionProps {
	readonly storyId: string;
	readonly busy: boolean;
	readonly onChange: (
		capability: SandboxBridgeCapability,
		granted: boolean,
	) => void;
}

/** 显示服务端确认的权限。诊断里没有缺失记录，不能推断该项已经授权。 */
export function StoryCardPermissions({
	storyId,
	busy,
	onChange,
}: CardPermissionProps) {
	const [policy, setPolicy] = useState<StorySandboxView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const active = useStorySandboxHost().storyId === storyId;
	const request = useRef(0);
	const load = useCallback(async () => {
		const id = ++request.current;
		setLoading(true);
		setError(null);
		try {
			const view = await api.getStorySandbox(storyId);
			if (id !== request.current) return;
			if (view.storyId !== storyId)
				throw new Error("故事已切换，请重新读取权限");
			setPolicy(view);
		} catch (err) {
			if (id === request.current)
				setError(err instanceof Error ? err.message : "读取原卡权限失败");
		} finally {
			if (id === request.current) setLoading(false);
		}
	}, [storyId]);
	useEffect(() => {
		if (!active) return;
		void load();
		const changed = (event: Event) => {
			if ((event as CustomEvent).detail?.storyId !== storyId) return;
			void load();
		};
		window.addEventListener("dramaticer:sandbox-refresh", changed);
		return () => {
			request.current += 1;
			window.removeEventListener("dramaticer:sandbox-refresh", changed);
		};
	}, [active, storyId, load]);

	if (!active) return null;

	return (
		<section aria-label="原卡权限" className="next-card next-stack">
			<strong>原卡权限</strong>
			<span className="next-muted">
				仅对当前故事生效，可随时撤回。代发消息和后台生成可能消耗模型额度。
			</span>
			{error ? (
				<div className="next-row">
					<span role="alert">{error}</span>
					<button
						type="button"
						className="next-btn"
						onClick={() => void load()}
					>
						重试
					</button>
				</div>
			) : policy === null ? (
				<span className="next-muted">正在读取权限…</span>
			) : (
				HIGH_PRIVILEGE_SANDBOX_CAPABILITIES.map((capability) => {
					const granted = policy.grantedCapabilities.includes(capability);
					const label = describeSandboxCapability(capability);
					return (
						<label
							className="next-row"
							key={capability}
							style={{ minHeight: 44 }}
						>
							<input
								type="checkbox"
								checked={granted}
								disabled={busy || loading}
								onChange={() => onChange(capability, !granted)}
							/>
							<span>{label}</span>
						</label>
					);
				})
			)}
		</section>
	);
}
