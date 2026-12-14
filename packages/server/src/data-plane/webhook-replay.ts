import { type StoryStore, appendOutboxEvent } from "@dramaticer/core";
import type { WebhookReplayResult } from "./story-types.js";

function originalPayload(store: StoryStore, eventId: string): string | null {
	return store.uow.run((ports) => {
		const row = ports.sqlite
			.prepare("SELECT payload FROM outbox_events WHERE id = ?")
			.get(eventId);
		return row !== null &&
			typeof row === "object" &&
			typeof (row as { readonly payload?: unknown }).payload === "string"
			? (row as { readonly payload: string }).payload
			: null;
	});
}

/**
 * 复制原 outbox 事件 payload 追加一条 webhook 事件；幂等键绑定 deliveryId，
 * 重复重放请求不会放大投递次数。原事件不存在时返回 null。
 */
export function replayWebhookOutboxEvent(
	store: StoryStore,
	originalEventId: string,
	deliveryId: string,
): WebhookReplayResult | null {
	const payload = originalPayload(store, originalEventId);
	if (payload === null) return null;
	const idempotencyKey = `webhook-replay:${deliveryId}`;
	const replay = store.uow.run((ports) =>
		appendOutboxEvent(ports.sqlite, {
			kind: "webhook",
			payload,
			idempotencyKey,
		}),
	);
	return { eventId: replay.id, idempotencyKey };
}
