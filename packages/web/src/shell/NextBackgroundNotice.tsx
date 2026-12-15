import type { BackgroundHealthView } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { NEXT_TESTIDS } from "./testids";

const POLL_MS = 20_000;

function dismissKey(storyId: string): string {
	return `dramaticer.background-notice.${storyId}`;
}

function readDismissed(storyId: string): string | null {
	try {
		return sessionStorage.getItem(dismissKey(storyId));
	} catch {
		return null;
	}
}

export function NextBackgroundNotice({
	storyId,
	active = true,
}: {
	readonly storyId: string;
	readonly active?: boolean;
}) {
	const [health, setHealth] = useState<BackgroundHealthView | null>(null);
	const [dismissed, setDismissed] = useState<string | null>(() =>
		readDismissed(storyId),
	);

	useEffect(() => {
		setDismissed(readDismissed(storyId));
	}, [storyId]);

	useEffect(() => {
		if (!active || storyId.length === 0) return;
		let cancelled = false;
		const load = () => {
			void api
				.getBackgroundHealth(storyId)
				.then((value) => {
					if (!cancelled) setHealth(value);
				})
				.catch(() => {
					if (!cancelled) setHealth(null);
				});
		};
		load();
		const timer = window.setInterval(load, POLL_MS);
		return () => {
			cancelled = true;
			window.clearInterval(timer);
		};
	}, [active, storyId]);

	if (health === null || !health.paused) return null;
	const signature = [health.model, health.channel, health.error].join("|");
	if (dismissed === signature) return null;
	const where = [
		health.model === null ? null : `模型 ${health.model}`,
		health.channel === null ? null : `渠道 ${health.channel}`,
	]
		.filter((item) => item !== null)
		.join(" · ");

	return (
		<div
			role="alert"
			className="next-health-alert next-background-notice"
			data-testid={NEXT_TESTIDS.backgroundNotice}
		>
			<div>
				<strong>后台任务连续失败 {health.failures} 次</strong>
				<p>
					{where === "" ? "后台任务失败" : `${where}失败`}
					{health.error === null ? "" : `：${health.error}`}
				</p>
			</div>
			<Link className="next-btn" to="/settings">
				检查渠道
			</Link>
			<button
				type="button"
				className="next-btn"
				onClick={() => {
					try {
						sessionStorage.setItem(dismissKey(storyId), signature);
					} catch (error) {
						console.warn("无法持久化后台提示关闭状态", error);
					}
					setDismissed(signature);
				}}
			>
				关闭
			</button>
		</div>
	);
}
