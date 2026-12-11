import type { ServerEventPayload } from "@dramaticer/protocol";

/**
 * 零外部依赖轻量 SWR 资源缓存（D4 + X7 + R1）：
 * - 同 key 在途请求去重，失效期间保留旧值（stale-while-revalidate）；
 * - 按 revision 向量去重重复事件；
 * - `connected` 首帧携带 `bootId` 变化时（服务重启）全量失效并触发活跃订阅重拉。
 */

export type ResourceStatus = "idle" | "loading" | "ready" | "error";

export interface ResourceEntry<T = unknown> {
	readonly key: string;
	readonly data: T | undefined;
	readonly error: unknown;
	readonly status: ResourceStatus;
	readonly fetching: boolean;
	readonly updatedAt: number;
	readonly revision: number;
	readonly stale: boolean;
}

export interface ResourceFetchOptions {
	readonly force?: boolean;
	readonly staleTimeMs?: number;
	readonly revision?: number;
}

export interface ConnectedApplyResult {
	readonly invalidatedAll: boolean;
	readonly changedChannels: readonly string[];
}

export interface ServerEventApplyResult {
	readonly deduplicated: boolean;
	readonly invalidatedKeys: readonly string[];
	readonly invalidatedAll: boolean;
}

export interface ResourceStoreOptions {
	readonly now?: () => number;
	readonly defaultStaleTimeMs?: number;
}

interface InternalEntry<T = unknown> {
	snapshot: ResourceEntry<T>;
	epoch: number;
	fetcher: (() => Promise<T>) | null;
	inFlight: Promise<T> | null;
	listeners: Set<() => void>;
}

const EMPTY_ENTRY_CACHE = new Map<string, ResourceEntry<undefined>>();

function emptyEntry(key: string): ResourceEntry<undefined> {
	let cached = EMPTY_ENTRY_CACHE.get(key);
	if (cached === undefined) {
		cached = Object.freeze({
			key,
			data: undefined,
			error: null,
			status: "idle" as const,
			fetching: false,
			updatedAt: 0,
			revision: 0,
			stale: true,
		});
		EMPTY_ENTRY_CACHE.set(key, cached);
	}
	return cached;
}

export interface ResourceStore {
	getEntry<T>(key: string): ResourceEntry<T>;
	seed<T>(key: string, data: T, revision?: number): void;
	registerFetcher<T>(key: string, fetcher: () => Promise<T>): () => void;
	bindChannel(channel: string, matcher: (key: string) => boolean): () => void;
	fetch<T>(
		key: string,
		fetcher: () => Promise<T>,
		options?: ResourceFetchOptions,
	): Promise<T>;
	invalidate(key: string, revalidateActive?: boolean): void;
	invalidateMatching(
		predicate: (key: string) => boolean,
		revalidateActive?: boolean,
	): string[];
	invalidateAll(revalidateActive?: boolean): string[];
	applyConnectedEvent(event: {
		readonly bootId: string;
		readonly versions?: Readonly<Record<string, number>>;
	}): ConnectedApplyResult;
	applyServerEvent(event: ServerEventPayload): ServerEventApplyResult;
	getBootId(): string | null;
	subscribe(key: string, listener: () => void): () => void;
	subscribeAll(listener: () => void): () => void;
	reset(): void;
}

export function createResourceStore(
	options: ResourceStoreOptions = {},
): ResourceStore {
	const now = options.now ?? (() => Date.now());
	const defaultStaleTimeMs = options.defaultStaleTimeMs ?? 0;
	const entries = new Map<string, InternalEntry>();
	const globalListeners = new Set<() => void>();
	const channelMatchers = new Map<string, Set<(key: string) => boolean>>();
	const channelVersions = new Map<string, number>();
	const storyRevisions = new Map<string, number>();
	let bootId: string | null = null;

	const ensureEntry = <T>(key: string): InternalEntry<T> => {
		let entry = entries.get(key) as InternalEntry<T> | undefined;
		if (entry === undefined) {
			entry = {
				snapshot: emptyEntry(key) as ResourceEntry<T>,
				epoch: 0,
				fetcher: null,
				inFlight: null,
				listeners: new Set(),
			};
			entries.set(key, entry as InternalEntry);
		}
		return entry;
	};

	const notify = (entry: InternalEntry): void => {
		for (const listener of entry.listeners) listener();
		for (const listener of globalListeners) listener();
	};

	const runFetch = <T>(
		key: string,
		fetcher: () => Promise<T>,
		fetchOptions: ResourceFetchOptions = {},
	): Promise<T> => {
		const entry = ensureEntry<T>(key);
		entry.fetcher = fetcher;
		const staleTime = fetchOptions.staleTimeMs ?? defaultStaleTimeMs;
		const isFresh =
			!fetchOptions.force &&
			entry.snapshot.status === "ready" &&
			!entry.snapshot.stale &&
			(staleTime <= 0 || now() - entry.snapshot.updatedAt <= staleTime);
		if (isFresh && entry.snapshot.data !== undefined) {
			return Promise.resolve(entry.snapshot.data);
		}
		if (entry.inFlight !== null && !fetchOptions.force) {
			return entry.inFlight;
		}
		const targetEpoch = ++entry.epoch;
		entry.snapshot = {
			...entry.snapshot,
			status: entry.snapshot.status === "ready" ? "ready" : "loading",
			fetching: true,
			error: null,
		};
		notify(entry as InternalEntry);

		const promise = fetcher().then(
			(data) => {
				if (entry.epoch === targetEpoch) {
					entry.inFlight = null;
					entry.snapshot = {
						key,
						data,
						error: null,
						status: "ready",
						fetching: false,
						updatedAt: now(),
						revision: Math.max(
							entry.snapshot.revision,
							fetchOptions.revision ?? entry.snapshot.revision,
						),
						stale: false,
					};
					notify(entry as InternalEntry);
				}
				return data;
			},
			(error: unknown) => {
				if (entry.epoch === targetEpoch) {
					entry.inFlight = null;
					entry.snapshot = {
						...entry.snapshot,
						error,
						status: entry.snapshot.data !== undefined ? "ready" : "error",
						fetching: false,
						stale: true,
					};
					notify(entry as InternalEntry);
				}
				throw error;
			},
		);
		entry.inFlight = promise;
		return promise;
	};

	const markStale = (key: string, revalidateActive: boolean): boolean => {
		const entry = entries.get(key);
		if (entry === undefined) return false;
		entry.epoch += 1;
		entry.inFlight = null;
		entry.snapshot = { ...entry.snapshot, stale: true };
		notify(entry);
		if (
			revalidateActive &&
			entry.listeners.size > 0 &&
			entry.fetcher !== null
		) {
			void runFetch(key, entry.fetcher, { force: true }).catch(() => {});
		}
		return true;
	};

	const invalidateMatching = (
		predicate: (key: string) => boolean,
		revalidateActive = true,
	): string[] => {
		const invalidated: string[] = [];
		for (const key of entries.keys()) {
			if (predicate(key) && markStale(key, revalidateActive)) {
				invalidated.push(key);
			}
		}
		return invalidated;
	};

	const invalidateChannel = (channel: string): string[] => {
		const matchers = channelMatchers.get(channel);
		if (matchers === undefined || matchers.size === 0) return [];
		return invalidateMatching((key) => {
			for (const match of matchers) {
				if (match(key)) return true;
			}
			return false;
		}, true);
	};

	const applyConnectedEvent = (event: {
		readonly bootId: string;
		readonly versions?: Readonly<Record<string, number>>;
	}): ConnectedApplyResult => {
		const incomingVersions = event.versions ?? {};
		if (bootId !== null && bootId !== event.bootId) {
			// X7/R1: 服务端进程重启后内存版本号归零，必须全量失效而非信任旧版本号。
			bootId = event.bootId;
			channelVersions.clear();
			storyRevisions.clear();
			for (const [k, v] of Object.entries(incomingVersions)) {
				channelVersions.set(k, v);
			}
			invalidateMatching(() => true, true);
			return { invalidatedAll: true, changedChannels: ["*"] };
		}
		if (bootId === null) {
			bootId = event.bootId;
			for (const [k, v] of Object.entries(incomingVersions)) {
				channelVersions.set(k, v);
			}
			return { invalidatedAll: false, changedChannels: [] };
		}
		const changed: string[] = [];
		for (const [channel, version] of Object.entries(incomingVersions)) {
			const prev = channelVersions.get(channel) ?? 0;
			if (version > prev) {
				channelVersions.set(channel, version);
				changed.push(channel);
				invalidateChannel(channel);
			}
		}
		return { invalidatedAll: false, changedChannels: changed };
	};

	const checkRevisionAdvance = (revKey: string, nextRev: number): boolean => {
		const prev = storyRevisions.get(revKey) ?? -1;
		if (nextRev <= prev) return false;
		storyRevisions.set(revKey, nextRev);
		return true;
	};

	return {
		getEntry<T>(key: string): ResourceEntry<T> {
			const entry = entries.get(key);
			return (entry?.snapshot ?? emptyEntry(key)) as ResourceEntry<T>;
		},

		seed<T>(key: string, data: T, revision = 0): void {
			const entry = ensureEntry<T>(key);
			entry.epoch += 1;
			entry.inFlight = null;
			entry.snapshot = {
				key,
				data,
				error: null,
				status: "ready",
				fetching: false,
				updatedAt: now(),
				revision: Math.max(entry.snapshot.revision, revision),
				stale: false,
			};
			notify(entry as InternalEntry);
		},

		registerFetcher<T>(key: string, fetcher: () => Promise<T>): () => void {
			const entry = ensureEntry<T>(key);
			entry.fetcher = fetcher;
			return () => {
				if (entry.fetcher === fetcher) entry.fetcher = null;
			};
		},

		bindChannel(
			channel: string,
			matcher: (key: string) => boolean,
		): () => void {
			let set = channelMatchers.get(channel);
			if (set === undefined) {
				set = new Set();
				channelMatchers.set(channel, set);
			}
			set.add(matcher);
			return () => {
				set?.delete(matcher);
			};
		},

		fetch: runFetch,

		invalidate(key: string, revalidateActive = true): void {
			markStale(key, revalidateActive);
		},

		invalidateMatching,

		invalidateAll(revalidateActive = true): string[] {
			return invalidateMatching(() => true, revalidateActive);
		},

		applyConnectedEvent,

		applyServerEvent(event: ServerEventPayload): ServerEventApplyResult {
			if (event.kind === "connected" && typeof event.bootId === "string") {
				const res = applyConnectedEvent({
					bootId: event.bootId,
					versions: event.versions,
				});
				return {
					deduplicated: false,
					invalidatedKeys: res.invalidatedAll ? [...entries.keys()] : [],
					invalidatedAll: res.invalidatedAll,
				};
			}
			const scope = event.storyId ?? "*";
			const revChecks: readonly [string, number | undefined][] = [
				[`${scope}:head`, event.headRevision],
				[`${scope}:memory`, event.memoryRevision],
				[`${scope}:edit`, event.editRevision],
			];
			const presentChecks = revChecks.filter(
				(pair): pair is [string, number] => typeof pair[1] === "number",
			);
			if (presentChecks.length > 0) {
				let anyAdvanced = false;
				for (const [revKey, rev] of presentChecks) {
					if (checkRevisionAdvance(revKey, rev)) anyAdvanced = true;
				}
				if (!anyAdvanced) {
					return {
						deduplicated: true,
						invalidatedKeys: [],
						invalidatedAll: false,
					};
				}
			}
			const matched = new Set<string>(invalidateChannel(event.kind));
			if (event.storyId) {
				for (const key of invalidateChannel(`${event.kind}:${event.storyId}`)) {
					matched.add(key);
				}
			}
			return {
				deduplicated: false,
				invalidatedKeys: [...matched],
				invalidatedAll: false,
			};
		},

		getBootId(): string | null {
			return bootId;
		},

		subscribe(key: string, listener: () => void): () => void {
			const entry = ensureEntry(key);
			entry.listeners.add(listener);
			return () => {
				entry.listeners.delete(listener);
			};
		},

		subscribeAll(listener: () => void): () => void {
			globalListeners.add(listener);
			return () => {
				globalListeners.delete(listener);
			};
		},

		reset(): void {
			for (const entry of entries.values()) {
				entry.epoch += 1;
				entry.inFlight = null;
			}
			entries.clear();
			channelVersions.clear();
			storyRevisions.clear();
			bootId = null;
			for (const listener of globalListeners) listener();
		},
	};
}
