import type {
	DirectionView as CoreDirectionView,
	DirectionEdit,
} from "@dramaticer/core";
import type { CanonWindowMode } from "./canon-compile.js";

/** 剧情走向页上的原著位置；没有绑定原著时为 null。 */
export interface CanonDirectionView {
	readonly bookId: string;
	readonly bookTitle: string;
	readonly eventId: number;
	readonly eventOrdinal: number;
	readonly chapterOrdinal: number;
	readonly title: string;
	readonly summary: string;
	readonly upcoming: readonly {
		readonly id: number;
		readonly title: string;
		readonly summary: string;
	}[];
	readonly pendingAdvance: number;
	readonly windowMode: CanonWindowMode;
	readonly allowFullBookSpoilers: boolean;
}

/** 剧情走向一页：两栏与剧透设置（含扩展插件投影）。 */
export interface DirectionView extends Omit<CoreDirectionView, "extensions"> {
	/** 原著故事当前演到的事件与接下来几件。 */
	readonly canon: CanonDirectionView | null;
}

/** 写入后重新读出的两栏内容。 */
export interface DirectionEditResult {
	readonly storyId: string;
	readonly view: DirectionView;
}

/** `POST /api/stories/:id/direction/edit` 的请求体。 */
export type DirectionEditRequest = DirectionEdit;
