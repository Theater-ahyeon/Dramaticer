import type { ChannelsView } from "@dramaticer/protocol";
import type { HttpTransport } from "./http";

let globalChannelsEpoch = 0;
const CHANNELS_CACHE = new WeakMap<
	HttpTransport,
	{ readonly epoch: number; readonly promise: Promise<ChannelsView> }
>();

/** 失效应用级 `/api/channels` 内存缓存（收到 `channels.updated` SSE 或写入变更后调用）。 */
export function invalidateChannelsCache(): void {
	globalChannelsEpoch += 1;
}

export function getChannelsCacheEpoch(): number {
	return globalChannelsEpoch;
}

export function getCachedChannels(
	http: HttpTransport,
	force = false,
): Promise<ChannelsView> {
	if (!force) {
		const cached = CHANNELS_CACHE.get(http);
		if (cached !== undefined && cached.epoch === globalChannelsEpoch) {
			return cached.promise;
		}
	}
	const epoch = globalChannelsEpoch;
	const promise = http
		.json<ChannelsView>("GET", "/api/channels")
		.catch((err) => {
			if (CHANNELS_CACHE.get(http)?.promise === promise) {
				CHANNELS_CACHE.delete(http);
			}
			throw err;
		});
	CHANNELS_CACHE.set(http, { epoch, promise });
	return promise;
}

export function primeChannelsCache(
	http: HttpTransport,
	view: ChannelsView,
): void {
	invalidateChannelsCache();
	CHANNELS_CACHE.set(http, {
		epoch: globalChannelsEpoch,
		promise: Promise.resolve(view),
	});
}
