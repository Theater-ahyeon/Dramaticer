import {
	type JsonObject,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import { SyncEngine, type SyncEngineOptions } from "./engine.js";
import { LocalSyncVault } from "./peer-vault.js";
import { LanPeerSyncTransport } from "./transport-lan-peer.js";
import { S3SyncTransport } from "./transport-s3.js";
import { WebDavSyncTransport } from "./transport-webdav.js";
import type {
	SyncAutoStoredConfig,
	SyncEngineStatus,
	SyncFetchFn,
	SyncTransport,
	SyncTransportConfig,
} from "./types.js";

export const SYNC_AUTO_CONFIG_KV_KEY = "sync.auto_config";

export interface CreateSyncTransportOptions {
	readonly fetch?: SyncFetchFn;
	readonly timeoutMs?: number;
}

export function createSyncTransport(
	config: SyncTransportConfig,
	options: CreateSyncTransportOptions = {},
): SyncTransport {
	switch (config.kind) {
		case "webdav":
			return new WebDavSyncTransport(config, options);
		case "s3":
			return new S3SyncTransport(config, options);
		case "lan-peer":
			return new LanPeerSyncTransport(config, options);
	}
}

export function readStoredSyncAutoConfig(
	store: StoryStore,
): SyncAutoStoredConfig | null {
	const raw = store.getAppValue(SYNC_AUTO_CONFIG_KV_KEY);
	if (!isJsonObject(raw)) return null;
	if (
		typeof raw.enabled !== "boolean" ||
		typeof raw.passphrase !== "string" ||
		!isJsonObject(raw.transport)
	) {
		return null;
	}
	const t = raw.transport;
	let transport: SyncTransportConfig | null = null;
	if (t.kind === "webdav" && typeof t.baseUrl === "string") {
		transport = {
			kind: "webdav",
			baseUrl: t.baseUrl,
			...(typeof t.username === "string" ? { username: t.username } : {}),
			...(typeof t.password === "string" ? { password: t.password } : {}),
			...(typeof t.prefix === "string" ? { prefix: t.prefix } : {}),
			...(typeof t.allowPrivateNetworks === "boolean"
				? { allowPrivateNetworks: t.allowPrivateNetworks }
				: {}),
		};
	} else if (
		t.kind === "s3" &&
		typeof t.endpoint === "string" &&
		typeof t.region === "string" &&
		typeof t.bucket === "string" &&
		typeof t.accessKeyId === "string" &&
		typeof t.secretAccessKey === "string"
	) {
		transport = {
			kind: "s3",
			endpoint: t.endpoint,
			region: t.region,
			bucket: t.bucket,
			accessKeyId: t.accessKeyId,
			secretAccessKey: t.secretAccessKey,
			...(typeof t.prefix === "string" ? { prefix: t.prefix } : {}),
			...(typeof t.sessionToken === "string"
				? { sessionToken: t.sessionToken }
				: {}),
			...(typeof t.forcePathStyle === "boolean"
				? { forcePathStyle: t.forcePathStyle }
				: {}),
			...(typeof t.allowPrivateNetworks === "boolean"
				? { allowPrivateNetworks: t.allowPrivateNetworks }
				: {}),
		};
	} else if (t.kind === "lan-peer" && typeof t.peerUrl === "string") {
		transport = {
			kind: "lan-peer",
			peerUrl: t.peerUrl,
			...(typeof t.token === "string" ? { token: t.token } : {}),
			...(typeof t.allowPrivateNetworks === "boolean"
				? { allowPrivateNetworks: t.allowPrivateNetworks }
				: {}),
		};
	}
	if (transport === null) return null;
	const debounceMs =
		typeof raw.debounceMs === "number" &&
		Number.isFinite(raw.debounceMs) &&
		raw.debounceMs >= 0
			? Math.floor(raw.debounceMs)
			: 1_500;
	const pollIntervalMs =
		typeof raw.pollIntervalMs === "number" &&
		Number.isFinite(raw.pollIntervalMs) &&
		raw.pollIntervalMs >= 200
			? Math.floor(raw.pollIntervalMs)
			: 15_000;
	const syncMediaOnPull =
		typeof raw.syncMediaOnPull === "boolean" ? raw.syncMediaOnPull : true;
	return {
		enabled: raw.enabled,
		passphrase: raw.passphrase,
		debounceMs,
		pollIntervalMs,
		syncMediaOnPull,
		transport,
	};
}

export function writeStoredSyncAutoConfig(
	store: StoryStore,
	config: SyncAutoStoredConfig,
): void {
	let transportJson: JsonObject;
	if (config.transport.kind === "webdav") {
		transportJson = {
			kind: "webdav",
			baseUrl: config.transport.baseUrl,
			...(config.transport.username === undefined
				? {}
				: { username: config.transport.username }),
			...(config.transport.password === undefined
				? {}
				: { password: config.transport.password }),
			...(config.transport.prefix === undefined
				? {}
				: { prefix: config.transport.prefix }),
			...(config.transport.allowPrivateNetworks === undefined
				? {}
				: { allowPrivateNetworks: config.transport.allowPrivateNetworks }),
		};
	} else if (config.transport.kind === "s3") {
		transportJson = {
			kind: "s3",
			endpoint: config.transport.endpoint,
			region: config.transport.region,
			bucket: config.transport.bucket,
			accessKeyId: config.transport.accessKeyId,
			secretAccessKey: config.transport.secretAccessKey,
			...(config.transport.prefix === undefined
				? {}
				: { prefix: config.transport.prefix }),
			...(config.transport.sessionToken === undefined
				? {}
				: { sessionToken: config.transport.sessionToken }),
			...(config.transport.forcePathStyle === undefined
				? {}
				: { forcePathStyle: config.transport.forcePathStyle }),
			...(config.transport.allowPrivateNetworks === undefined
				? {}
				: { allowPrivateNetworks: config.transport.allowPrivateNetworks }),
		};
	} else {
		transportJson = {
			kind: "lan-peer",
			peerUrl: config.transport.peerUrl,
			...(config.transport.token === undefined
				? {}
				: { token: config.transport.token }),
			...(config.transport.allowPrivateNetworks === undefined
				? {}
				: { allowPrivateNetworks: config.transport.allowPrivateNetworks }),
		};
	}
	const payload: JsonObject = {
		enabled: config.enabled,
		passphrase: config.passphrase,
		debounceMs: config.debounceMs,
		pollIntervalMs: config.pollIntervalMs,
		syncMediaOnPull: config.syncMediaOnPull,
		transport: transportJson,
	};
	store.setAppValue(SYNC_AUTO_CONFIG_KV_KEY, payload);
}

const storeEngines = new WeakMap<StoryStore, SyncEngine>();
const storeVaults = new WeakMap<StoryStore, LocalSyncVault>();

export function getStoreSyncVault(
	store: StoryStore,
	mediaDir: string,
): LocalSyncVault {
	let vault = storeVaults.get(store);
	if (vault === undefined) {
		vault = new LocalSyncVault(mediaDir);
		storeVaults.set(store, vault);
	}
	return vault;
}

export function getStoreSyncEngine(store: StoryStore): SyncEngine | null {
	return storeEngines.get(store) ?? null;
}

export async function reconfigureStoreSyncEngine(
	store: StoryStore,
	config: SyncAutoStoredConfig,
	deps: {
		readonly mediaDir: string;
		readonly isBusy: () => boolean;
		readonly fetch?: SyncFetchFn;
		readonly now?: () => number;
		readonly log?: (line: string) => void;
	},
): Promise<SyncEngine | null> {
	const previous = storeEngines.get(store);
	if (previous !== undefined) {
		await previous.close();
		storeEngines.delete(store);
	}
	writeStoredSyncAutoConfig(store, config);
	if (config.passphrase.trim().length === 0) {
		return null;
	}
	const transport = createSyncTransport(config.transport, {
		...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
	});
	const engineOptions: SyncEngineOptions = {
		store,
		mediaDir: deps.mediaDir,
		passphrase: config.passphrase,
		transport,
		isBusy: deps.isBusy,
		debounceMs: config.debounceMs,
		pollIntervalMs: config.pollIntervalMs,
		syncMediaOnPull: config.syncMediaOnPull,
		...(deps.now === undefined ? {} : { now: deps.now }),
		...(deps.log === undefined ? {} : { log: deps.log }),
	};
	const engine = new SyncEngine(engineOptions);
	storeEngines.set(store, engine);
	if (config.enabled) {
		engine.start();
	}
	return engine;
}

export function ensureStoreSyncEngine(
	store: StoryStore,
	deps: {
		readonly mediaDir: string;
		readonly isBusy: () => boolean;
		readonly fetch?: SyncFetchFn;
		readonly now?: () => number;
		readonly log?: (line: string) => void;
	},
): SyncEngine | null {
	const existing = storeEngines.get(store);
	if (existing !== undefined) return existing;
	const stored = readStoredSyncAutoConfig(store);
	if (stored === null || stored.passphrase.trim().length === 0) return null;
	const transport = createSyncTransport(stored.transport, {
		...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
	});
	const engine = new SyncEngine({
		store,
		mediaDir: deps.mediaDir,
		passphrase: stored.passphrase,
		transport,
		isBusy: deps.isBusy,
		debounceMs: stored.debounceMs,
		pollIntervalMs: stored.pollIntervalMs,
		syncMediaOnPull: stored.syncMediaOnPull,
		...(deps.now === undefined ? {} : { now: deps.now }),
		...(deps.log === undefined ? {} : { log: deps.log }),
	});
	storeEngines.set(store, engine);
	if (stored.enabled) {
		engine.start();
	}
	return engine;
}

export function buildIdleSyncEngineStatus(
	store: StoryStore,
	stored: SyncAutoStoredConfig | null,
): SyncEngineStatus {
	return {
		enabled: stored?.enabled ?? false,
		running: false,
		state: "idle",
		deviceId: store.getSyncDeviceId(),
		transportKind: stored?.transport.kind ?? null,
		lastSyncAt: null,
		lastPushAt: null,
		lastPullAt: null,
		lastError: null,
		pendingConflictCount: 0,
		conflictRetryCount: 0,
		nextRetryAt: null,
		pushedSegments: 0,
		pulledSegments: 0,
		pushedBlobs: 0,
		pulledBlobs: 0,
	};
}
