import type { ServerEventKind, ServerEventPayload } from "@dramaticer/protocol";
import { useEffect, useRef } from "react";
import { api } from "../api";

const SUBSCRIBED_EVENTS: readonly Exclude<ServerEventKind, "connected">[] = [
	"turn.state",
	"jobs.updated",
	"story.updated",
	"channels.updated",
	"assistant.updated",
	"worldsmith.updated",
	"canon.updated",
];

/**
 * 订阅服务端 SSE 失效推送（`GET /api/events`）。
 * 在支持 `EventSource` 的浏览器环境中建立轻量长连，把后台任务完成、回合态变化与设置变更实时送达前端；
 * 在无 `EventSource` 的测试/SSR 环境中自动静默退化，不影响功能。
 */
export function useServerEvents(
	storyId: string | null,
	onEvent: (event: ServerEventPayload) => void,
	enabled = true,
): boolean {
	const handlerRef = useRef(onEvent);
	handlerRef.current = onEvent;
	const supported =
		enabled &&
		typeof window !== "undefined" &&
		typeof EventSource !== "undefined" &&
		typeof api.eventsUrl === "function";

	useEffect(() => {
		if (!supported) return;
		let disposed = false;
		let source: EventSource | null = null;
		let reconnectTimer: number | undefined;
		let retryMs = 1_500;

		const cleanup = () => {
			if (source !== null) {
				source.close();
				source = null;
			}
			if (reconnectTimer !== undefined) {
				window.clearTimeout(reconnectTimer);
				reconnectTimer = undefined;
			}
		};

		const connect = () => {
			if (disposed) return;
			cleanup();
			try {
				source = new EventSource(api.eventsUrl(storyId));
			} catch {
				return;
			}
			source.addEventListener("connected", () => {
				retryMs = 1_500;
			});
			for (const kind of SUBSCRIBED_EVENTS) {
				source.addEventListener(kind, (raw) => {
					if (disposed) return;
					try {
						const payload = JSON.parse(
							(raw as MessageEvent<string>).data,
						) as ServerEventPayload;
						handlerRef.current(payload);
					} catch {
						// 忽略畸形事件帧。
					}
				});
			}
			source.onerror = () => {
				if (disposed) return;
				cleanup();
				const delay = retryMs;
				retryMs = Math.min(30_000, retryMs * 2);
				reconnectTimer = window.setTimeout(connect, delay);
			};
		};

		connect();
		return () => {
			disposed = true;
			cleanup();
		};
	}, [storyId, supported]);

	return supported;
}
