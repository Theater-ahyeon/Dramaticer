import { randomUUID } from "node:crypto";
import {
	linkSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	type EncryptedSyncEnvelope,
	type JsonObject,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import { isValidSha256Hex } from "./types.js";

const SYNC_ENGINE_STATE_KV_KEY = "sync.engine_state";

export interface PersistedEngineState {
	lastPushedSeq: number;
	appliedSegments: string[];
	uploadedBlobs: string[];
}

export function readPersistedEngineState(
	store: StoryStore,
): PersistedEngineState {
	const raw = store.getAppValue(SYNC_ENGINE_STATE_KV_KEY);
	if (!isJsonObject(raw)) {
		return { lastPushedSeq: 0, appliedSegments: [], uploadedBlobs: [] };
	}
	const lastPushedSeq =
		typeof raw.lastPushedSeq === "number" &&
		Number.isInteger(raw.lastPushedSeq) &&
		raw.lastPushedSeq >= 0
			? raw.lastPushedSeq
			: 0;
	const appliedSegments = Array.isArray(raw.appliedSegments)
		? raw.appliedSegments.filter((v): v is string => typeof v === "string")
		: [];
	const uploadedBlobs = Array.isArray(raw.uploadedBlobs)
		? raw.uploadedBlobs.filter((v): v is string => typeof v === "string")
		: [];
	return { lastPushedSeq, appliedSegments, uploadedBlobs };
}

export function writePersistedEngineState(
	store: StoryStore,
	state: PersistedEngineState,
): void {
	const json: JsonObject = {
		lastPushedSeq: state.lastPushedSeq,
		appliedSegments: state.appliedSegments,
		uploadedBlobs: state.uploadedBlobs,
	};
	store.setAppValue(SYNC_ENGINE_STATE_KV_KEY, json);
}

export function localMediaBlobPath(mediaDir: string, sha256: string): string {
	const sha = sha256.trim().toLowerCase();
	if (!isValidSha256Hex(sha)) {
		throw new Error(`非法媒体块 SHA-256：${sha256}`);
	}
	return join(mediaDir, "blobs", sha.slice(0, 2), sha);
}

export function writeLocalMediaBlob(
	mediaDir: string,
	sha256: string,
	bytes: Uint8Array,
): void {
	const target = localMediaBlobPath(mediaDir, sha256);
	mkdirSync(dirname(target), { recursive: true });
	const tmp = join(dirname(target), `.${sha256}.${randomUUID()}.tmp`);
	try {
		writeFileSync(tmp, bytes, { flag: "wx" });
		try {
			linkSync(tmp, target);
		} catch (error) {
			if (
				typeof error === "object" &&
				error !== null &&
				"code" in error &&
				error.code === "EEXIST"
			) {
				if (!readFileSync(target).equals(Buffer.from(bytes))) {
					throw new Error(`本地媒体文件内容与 sha256 不一致：${sha256}`);
				}
				return;
			}
			throw error;
		}
	} finally {
		rmSync(tmp, { force: true });
	}
}

export function parseEnvelopeJson(rawText: string): EncryptedSyncEnvelope {
	const parsed: unknown = JSON.parse(rawText);
	if (!isJsonObject(parsed)) {
		throw new Error("远端同步分段不是合法 JSON 对象");
	}
	const kdfParams = parsed.kdfParams;
	if (
		parsed.version !== 1 ||
		parsed.kdf !== "scrypt" ||
		parsed.cipher !== "aes-256-gcm" ||
		!isJsonObject(kdfParams) ||
		typeof kdfParams.N !== "number" ||
		typeof kdfParams.r !== "number" ||
		typeof kdfParams.p !== "number" ||
		typeof kdfParams.keyLen !== "number" ||
		typeof parsed.saltBase64 !== "string" ||
		typeof parsed.ivBase64 !== "string" ||
		typeof parsed.authTagBase64 !== "string" ||
		typeof parsed.ciphertextBase64 !== "string" ||
		typeof parsed.exportedAt !== "string" ||
		typeof parsed.sourceDeviceId !== "string" ||
		typeof parsed.fromSeq !== "number" ||
		typeof parsed.toSeq !== "number" ||
		(parsed.latestHlc !== null && typeof parsed.latestHlc !== "string")
	) {
		throw new Error("远端同步分段信封结构损坏");
	}
	return {
		version: 1,
		kdf: "scrypt",
		kdfParams: {
			N: kdfParams.N,
			r: kdfParams.r,
			p: kdfParams.p,
			keyLen: kdfParams.keyLen,
		},
		cipher: "aes-256-gcm",
		saltBase64: parsed.saltBase64,
		ivBase64: parsed.ivBase64,
		authTagBase64: parsed.authTagBase64,
		ciphertextBase64: parsed.ciphertextBase64,
		exportedAt: parsed.exportedAt,
		sourceDeviceId: parsed.sourceDeviceId,
		fromSeq: parsed.fromSeq,
		toSeq: parsed.toSeq,
		latestHlc: parsed.latestHlc,
	};
}
