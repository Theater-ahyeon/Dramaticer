export type QuickReplyScope = "global" | "profile" | "story";

export interface QuickReplyItemDto {
	readonly id: string;
	readonly label: string;
	readonly message: string;
	readonly title?: string;
	readonly preventAutoExecute?: boolean;
	readonly order: number;
}

export interface QuickReplySetDto {
	readonly id: string;
	readonly name: string;
	readonly scope: QuickReplyScope;
	readonly scopeId: string | null;
	readonly description: string;
	readonly enabled: boolean;
	readonly items: readonly QuickReplyItemDto[];
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface QuickReplySetListResponse {
	readonly sets: readonly QuickReplySetDto[];
}

export interface CreateQuickReplySetRequest {
	readonly id?: string;
	readonly name: string;
	readonly scope?: QuickReplyScope;
	readonly scopeId?: string | null;
	readonly description?: string;
	readonly enabled?: boolean;
	readonly items?: readonly QuickReplyItemDto[];
}

export interface UpdateQuickReplySetRequest {
	readonly name?: string;
	readonly scope?: QuickReplyScope;
	readonly scopeId?: string | null;
	readonly description?: string;
	readonly enabled?: boolean;
	readonly items?: readonly QuickReplyItemDto[];
}

export interface DeleteQuickReplySetResponse {
	readonly deleted: boolean;
}

export interface QuickReplySetExportDto {
	readonly version: 1;
	readonly exportedAt: string;
	readonly sets: readonly QuickReplySetDto[];
}
