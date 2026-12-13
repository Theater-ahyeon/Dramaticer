import { safeOutboundFetch } from "../safe-outbound-fetch.js";
import {
	type LanPeerTransportConfig,
	type RemoteSegmentRef,
	type SyncFetchFn,
	type SyncTransport,
	isValidSha256Hex,
	parseRemoteSegmentKey,
} from "./types.js";

export interface LanPeerSyncTransportOptions {
	readonly fetch?: SyncFetchFn;
	readonly timeoutMs?: number;
}

/**
 * 零知识 LAN Peer 传输适配器（零外部云依赖）：
 * - 直接对接局域网对端 Dramaticer 实例的 `/api/sync/peer/**` 密文保险库；
 * - 仅传输端到端密文分段日志与加密媒体块，对端永不接触明文口令。
 */
export class LanPeerSyncTransport implements SyncTransport {
	readonly kind = "lan-peer" as const;
	readonly #baseUrl: string;
	readonly #token: string | null;
	readonly #fetchFn: SyncFetchFn;

	constructor(
		config: LanPeerTransportConfig,
		options: LanPeerSyncTransportOptions = {},
	) {
		this.#baseUrl = config.peerUrl.trim().replace(/\/+$/, "");
		this.#token =
			config.token !== undefined && config.token.trim().length > 0
				? config.token.trim()
				: null;
		const allowPrivateNetworks = config.allowPrivateNetworks ?? true;
		const timeoutMs = options.timeoutMs ?? 20_000;
		this.#fetchFn =
			options.fetch ??
			((input, init) =>
				safeOutboundFetch(input, init, {
					allowPrivateNetworks,
					timeoutMs,
				}));
	}

	#headers(extra: Record<string, string> = {}): Record<string, string> {
		if (this.#token === null) return extra;
		return {
			authorization: `Bearer ${this.#token}`,
			"x-dramaticer-sync-token": this.#token,
			...extra,
		};
	}

	async listSegments(
		signal?: AbortSignal,
	): Promise<readonly RemoteSegmentRef[]> {
		const res = await this.#fetchFn(`${this.#baseUrl}/api/sync/peer/segments`, {
			method: "GET",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (!res.ok) {
			throw new Error(`LAN Peer 列表查询失败（HTTP ${res.status}）`);
		}
		const body = (await res.json()) as {
			readonly segments?: readonly { readonly key?: unknown }[];
		};
		const out: RemoteSegmentRef[] = [];
		for (const item of body.segments ?? []) {
			if (typeof item.key !== "string") continue;
			const ref = parseRemoteSegmentKey(item.key);
			if (ref !== null) out.push(ref);
		}
		out.sort(
			(a, b) =>
				a.fromSeq - b.fromSeq ||
				a.toSeq - b.toSeq ||
				a.key.localeCompare(b.key),
		);
		return out;
	}

	async putSegment(
		ref: RemoteSegmentRef,
		payload: string,
		signal?: AbortSignal,
	): Promise<void> {
		const url = `${this.#baseUrl}/api/sync/peer/segments/${encodeURIComponent(ref.deviceId)}/${encodeURIComponent(ref.fileName)}`;
		const res = await this.#fetchFn(url, {
			method: "PUT",
			headers: this.#headers({
				"content-type": "application/json; charset=utf-8",
			}),
			body: payload,
			...(signal === undefined ? {} : { signal }),
		});
		if (!res.ok) {
			throw new Error(`LAN Peer 上传分段失败（HTTP ${res.status}）`);
		}
	}

	async getSegment(key: string, signal?: AbortSignal): Promise<string | null> {
		const parsed = parseRemoteSegmentKey(key);
		if (parsed === null) {
			throw new Error(`非法分段键：${key}`);
		}
		const url = `${this.#baseUrl}/api/sync/peer/segments/${encodeURIComponent(parsed.deviceId)}/${encodeURIComponent(parsed.fileName)}`;
		const res = await this.#fetchFn(url, {
			method: "GET",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`LAN Peer 拉取分段失败（HTTP ${res.status}）`);
		}
		return await res.text();
	}

	#blobUrl(sha256: string): string {
		const normalized = sha256.trim().toLowerCase();
		if (!isValidSha256Hex(normalized)) {
			throw new Error(`非法媒体块 SHA-256：${sha256}`);
		}
		return `${this.#baseUrl}/api/sync/peer/blobs/${encodeURIComponent(normalized)}`;
	}

	async hasBlob(sha256: string, signal?: AbortSignal): Promise<boolean> {
		const res = await this.#fetchFn(this.#blobUrl(sha256), {
			method: "HEAD",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return false;
		if (res.ok) return true;
		throw new Error(`LAN Peer 探测媒体块失败（HTTP ${res.status}）`);
	}

	async putBlob(
		sha256: string,
		payload: Uint8Array,
		signal?: AbortSignal,
	): Promise<void> {
		const res = await this.#fetchFn(this.#blobUrl(sha256), {
			method: "PUT",
			headers: this.#headers({ "content-type": "application/octet-stream" }),
			body: Buffer.from(payload),
			...(signal === undefined ? {} : { signal }),
		});
		if (!res.ok) {
			throw new Error(`LAN Peer 上传媒体块失败（HTTP ${res.status}）`);
		}
	}

	async getBlob(
		sha256: string,
		signal?: AbortSignal,
	): Promise<Uint8Array | null> {
		const res = await this.#fetchFn(this.#blobUrl(sha256), {
			method: "GET",
			headers: this.#headers(),
			...(signal === undefined ? {} : { signal }),
		});
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new Error(`LAN Peer 下载媒体块失败（HTTP ${res.status}）`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}
}
