import type { ServerEventKind, ServerEventPayload } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { invalidateChannelsCache } from "../api/channels-cache";

const SUBSCRIBED_EVENTS: readonly Exclude<ServerEventKind, "connected">[] = [
	"turn.state",
	"jobs.updated",
	"story.updated",
	"channels.updated",
	"assistant.updated",
	"worldsmith.updated",
	"canon.updated",
];

interface EventSubscriber {
	readonly onEvent: (event: ServerEventPayload) => void;
	readonly onDegraded: (degraded: boolean) => void;
}

interface SharedEventEntry {
	readonly url: string;
	readonly subscribers: Set<EventSubscriber>;
	source: EventSource | null;
	reconnectTimer: number | undefined;
	retryMs: number;
	degraded: boolean;
}

const sharedEventSources = new Map<string, SharedEventEntry>();

function cleanupSharedEntry(entry: SharedEventEntry): void {
	if (entry.source !== null) {
		entry.source.close();
		entry.source = null;
	}
	if (entry.reconnectTimer !== undefined) {
		window.clearTimeout(entry.reconnectTimer);
		entry.reconnectTimer = undefined;
	}
}

function setEntryDegraded(entry: SharedEventEntry, degraded: boolean): void {
	entry.degraded = degraded;
	for (const sub of entry.subscribers) sub.onDegraded(degraded);
}

function connectSharedEntry(entry: SharedEventEntry): void {
	if (entry.subscribers.size === 0) return;
	cleanupSharedEntry(entry);
	let source: EventSource;
	try {
		source = new EventSource(entry.url);
	} catch {
		setEntryDegraded(entry, true);
		return;
	}
	entry.source = source;
	source.addEventListener("connected", () => {
		entry.retryMs = 1_500;
		setEntryDegraded(entry, false);
	});
	for (const kind of SUBSCRIBED_EVENTS) {
		source.addEventListener(kind, (raw) => {
			if (entry.subscribers.size === 0) return;
			try {
				const payload = JSON.parse(
					(raw as MessageEvent<string>).data,
				) as ServerEventPayload;
				if (payload.kind === "channels.updated") {
					invalidateChannelsCache();
				}
				for (const sub of [...entry.subscribers]) sub.onEvent(payload);
			} catch {
				// 忽略畸形事件帧。
			}
		});
	}
	source.onerror = () => {
		if (entry.subscribers.size === 0) return;
		setEntryDegraded(entry, true);
		cleanupSharedEntry(entry);
		const delay = entry.retryMs;
		entry.retryMs = Math.min(30_000, entry.retryMs * 2);
		entry.reconnectTimer = window.setTimeout(
			() => connectSharedEntry(entry),
			delay,
		);
	};
}

/**
 * 订阅服务端 SSE 失效推送（`GET /api/events`）。
 * 在支持 `EventSource` 的浏览器环境中按 URL 复用单条轻量长连，把后台任务完成、回合态变化与设置变更实时送达前端；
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

	const [sseDegraded, setSseDegraded] = useState(false);

	useEffect(() => {
		if (!supported) {
			setSseDegraded(false);
			return;
		}
		const url = api.eventsUrl(storyId);
		let entry = sharedEventSources.get(url);
		if (entry === undefined) {
			entry = {
				url,
				subscribers: new Set(),
				source: null,
				reconnectTimer: undefined,
				retryMs: 1_500,
				degraded: false,
			};
			sharedEventSources.set(url, entry);
		}
		const subscriber: EventSubscriber = {
			onEvent: (payload) => handlerRef.current(payload),
			onDegraded: setSseDegraded,
		};
		entry.subscribers.add(subscriber);
		setSseDegraded(entry.degraded);
		if (entry.source === null && entry.reconnectTimer === undefined) {
			connectSharedEntry(entry);
		}
		return () => {
			entry.subscribers.delete(subscriber);
			if (entry.subscribers.size === 0) {
				cleanupSharedEntry(entry);
				sharedEventSources.delete(url);
			}
		};
	}, [storyId, supported]);

	return supported && !sseDegraded;
}
