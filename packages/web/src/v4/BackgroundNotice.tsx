import type { LlmModelRole } from "@dramaticer/core";
import type { BackgroundHealthView } from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { MODEL_ROLE_CHOICES } from "./channels-form";
import { TLink, sp } from "./ui";
import { useServerEvents } from "./useServerEvents";

// 后台失败可见（refactor/03）：后台任务连续因为渠道失败而出错时，故事页顶部显示
// 「后台任务连续失败 N 次」与原因；后台恢复后自动消失，关掉的同一条不再出现。

export type { BackgroundHealthView };

const POLL_MS = 20_000;

function dismissKey(storyId: string): string {
	return `dramaticer.background-notice.${storyId}`;
}

function signatureOf(health: BackgroundHealthView): string {
	return [health.model, health.channel, health.error].join("|");
}

function readDismissed(storyId: string): string | null {
	try {
		return sessionStorage.getItem(dismissKey(storyId));
	} catch {
		return null;
	}
}

/** 岗位的界面名字；读不到岗位时说「后台」。 */
export function describeRoles(roles: readonly LlmModelRole[]): string {
	const labels = roles.flatMap((role) => {
		const choice = MODEL_ROLE_CHOICES.find((item) => item.value === role);
		return choice === undefined ? [] : [choice.label];
	});
	return labels.length === 0 ? "后台" : labels.join("、");
}

export function BackgroundNotice({
	storyId,
	tick,
	health: providedHealth,
	onJumpToNode,
}: {
	readonly storyId: string;
	/** 回合结束等时机变化一次，让提示重新读取后台状态。 */
	readonly tick: number;
	readonly health?: BackgroundHealthView | null;
	readonly onJumpToNode?: (nodeId: string) => void;
}) {
	const [polledHealth, setPolledHealth] = useState<BackgroundHealthView | null>(
		null,
	);
	const health = providedHealth === undefined ? polledHealth : providedHealth;
	const [dismissed, setDismissed] = useState<string | null>(() =>
		readDismissed(storyId),
	);

	const loadRef = useRef<() => void>(() => {});
	const sseActive = useServerEvents(
		storyId || null,
		useCallback(
			(event) => {
				if (
					event.storyId !== undefined &&
					event.storyId !== null &&
					event.storyId !== storyId
				) {
					return;
				}
				if (
					event.kind === "jobs.updated" ||
					event.kind === "channels.updated" ||
					event.kind === "story.updated"
				) {
					loadRef.current();
				}
			},
			[storyId],
		),
		providedHealth === undefined && storyId.length > 0,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: tick 只用来触发重新读取
	useEffect(() => {
		if (providedHealth !== undefined) return;
		let active = true;
		const load = () => {
			void api
				.get<BackgroundHealthView>(sp(storyId, "/background/health"))
				.then((value) => {
					if (active) setPolledHealth(value);
				})
				.catch(() => {
					// 读不到状态时不显示提示，不打扰正文。
				});
		};
		loadRef.current = load;
		load();
		if (sseActive) {
			return () => {
				active = false;
			};
		}
		const timer = window.setInterval(load, POLL_MS);
		return () => {
			active = false;
			window.clearInterval(timer);
		};
	}, [storyId, tick, providedHealth, sseActive]);

	if (health === null || !health.paused) return null;
	const signature = signatureOf(health);
	if (dismissed === signature) return null;
	const where = [
		health.model === null ? null : `模型 ${health.model}`,
		health.channel === null ? null : `渠道 ${health.channel}`,
	]
		.filter((item) => item !== null)
		.join(" · ");
	return (
		<output className="bgnotice">
			<div>
				<b>后台任务连续失败 {health.failures} 次</b>
				<p>
					{describeRoles(health.roles)}失败
					{where === "" ? "" : `（${where}）`}
					{health.error === null ? "" : `：${health.error}`}
				</p>
			</div>
			{health.failedNodeId !== null && onJumpToNode !== undefined ? (
				<button
					type="button"
					className="btn sm"
					onClick={() => {
						if (health.failedNodeId !== null) {
							onJumpToNode(health.failedNodeId);
						}
					}}
				>
					定位失败楼层
				</button>
			) : null}
			<TLink className="btn sm" to="/settings">
				检查渠道
			</TLink>
			<button
				type="button"
				className="btn ghost sm"
				onClick={() => {
					try {
						sessionStorage.setItem(dismissKey(storyId), signature);
					} catch {
						// 存不了就只在这一次关掉。
					}
					setDismissed(signature);
				}}
			>
				关闭
			</button>
		</output>
	);
}
