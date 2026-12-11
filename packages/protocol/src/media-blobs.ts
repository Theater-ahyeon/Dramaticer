import type { MediaBlobKind, MediaBlobRecord } from "@dramaticer/core";

/** 后续只读内容路由：SVG/HTML 响应必须设置 Content-Security-Policy: sandbox；所有内容寻址响应使用 Cache-Control: public, max-age=31536000, immutable。 */
export type MediaBlobDto = MediaBlobRecord;
export type { MediaBlobKind } from "@dramaticer/core";

export interface MediaBlobUploadRequest {
	readonly contentBase64: string;
	readonly mimeType: string;
	readonly kind: MediaBlobKind;
	readonly filename?: string;
}

export interface MediaBlobUploadResponse {
	readonly blob: MediaBlobDto;
	readonly url: string;
}

export interface MediaBlobListRequest {
	readonly ids: readonly string[];
}

export interface MediaBlobListResponse {
	readonly blobs: readonly MediaBlobDto[];
}

export interface DeleteMediaBlobResponse {
	readonly deleted: boolean;
}
