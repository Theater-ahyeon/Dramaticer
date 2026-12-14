export interface TenantStoryAuditContext {
	readonly actor: string;
	readonly requestId: string;
}

export interface WebhookReplayResult {
	readonly eventId: string;
	readonly idempotencyKey: string;
}

export interface StoryAsset {
	readonly id: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly mime: string;
	readonly storageKey: string;
	readonly createdAt: string;
}
