// server 沙箱持久化端点：sandbox_storage 配额与 KV 存取、受守台账状态读写（I12 / I16）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type JsonValue,
	SANDBOX_STORAGE_STORY_QUOTA_BYTES,
	type StoryStore,
	assertJsonValue,
	commitGuardedLedgerWrites,
	isSandboxStorageScope,
	readLedger,
	recordSandboxRejection,
} from "@dramaticer/core";
import type {
	SandboxStateQueryView,
	SandboxStateWriteResult,
	SandboxStorageMutationResult,
	SandboxStorageSnapshotView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	storyRendererDeclaredPolicy,
	storyRendererWritePolicy,
} from "./renderers.js";
import {
	assertKnownKeys,
	fieldError,
	pathFromQuery,
	readObjectBody,
	requireMethod,
	requireObject,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import {
	boundedText,
	requireSandboxBridgeCapability,
	resolveStoryScope,
} from "./routes-sandbox-policy.js";
import type { ApiRouteOptions } from "./routes.js";

export function readStorageSnapshotView(
	store: StoryStore,
	storyId: string,
): SandboxStorageSnapshotView {
	const entries = store.listSandboxStorage(storyId);
	const local: Record<string, string> = {};
	const session: Record<string, string> = {};
	for (const entry of entries) {
		if (entry.scope === "local") local[entry.key] = entry.value;
		else session[entry.key] = entry.value;
	}
	return {
		storyId,
		quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
		usedBytes: store.getSandboxStorageUsageBytes(storyId),
		local,
		session,
	};
}

export async function handleSandboxStorageRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	if (method === "GET") {
		const view: SandboxStorageSnapshotView = readStorageSnapshotView(
			options.store,
			storyId,
		);
		sendJson(res, 200, view);
		return;
	}
	if (method === "DELETE") {
		if (url.searchParams.get("confirm") !== "true") {
			throw fieldError("confirm", "清空故事沙箱存储需要显式传入 confirm=true");
		}
		options.store.purgeStorySandboxStorage(storyId);
		const result: SandboxStorageMutationResult = {
			ok: true,
			usedBytes: options.store.getSandboxStorageUsageBytes(storyId),
			quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
		};
		sendJson(res, 200, result);
		return;
	}
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["renderer", "op", "scope", "key", "value", "confirm"]);
	const op = body.op;
	if (op !== "set" && op !== "remove" && op !== "clear" && op !== "purge") {
		throw fieldError("op", "op 只能是 set、remove、clear 或 purge");
	}
	if (op === "purge") {
		if (body.confirm !== true) {
			throw fieldError("confirm", "重置沙箱存储需要显式确认 confirm: true");
		}
		options.store.purgeStorySandboxStorage(storyId);
	} else if (op === "clear") {
		if (body.scope !== undefined && !isSandboxStorageScope(body.scope)) {
			throw fieldError("scope", "scope 只能是 local 或 session");
		}
		options.store.clearSandboxStorage(storyId, body.scope);
	} else {
		if (!isSandboxStorageScope(body.scope)) {
			throw fieldError("scope", "scope 只能是 local 或 session");
		}
		const key = typeof body.key === "string" ? body.key : "";
		if (key.length === 0) {
			throw fieldError("key", "key 必须是非空字符串");
		}
		if (op === "set") {
			const value = typeof body.value === "string" ? body.value : "";
			try {
				options.store.setSandboxStorageItem(storyId, body.scope, key, value);
			} catch (error) {
				throw toBadRequest(error, "value");
			}
		} else {
			options.store.removeSandboxStorageItem(storyId, body.scope, key);
		}
	}
	const result: SandboxStorageMutationResult = {
		ok: true,
		usedBytes: options.store.getSandboxStorageUsageBytes(storyId),
		quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
	};
	sendJson(res, 200, result);
}

export async function handleSandboxStateRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	if (method === "GET") {
		const nodeId = requireText(url.searchParams.get("nodeId"), "nodeId");
		const node = requireStoryNode(options.store, storyId, nodeId);
		const path = pathFromQuery(url);
		const value = readLedger(options.store, node.id, path);
		const view: SandboxStateQueryView = {
			nodeId: node.id,
			path,
			value: value === undefined ? null : (value as JsonValue),
		};
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["renderer", "nodeId", "write"]);
	const renderer = boundedText(body.renderer, "renderer", 200);
	const node = requireStoryNode(
		options.store,
		storyId,
		requireText(body.nodeId, "nodeId"),
	);
	const write = requireObject(body.write, "write");
	assertKnownKeys(write, ["path", "op", "value"], "write");
	const scope = await resolveStoryScope(options, storyId);
	const declaredPolicy = storyRendererDeclaredPolicy(
		options.store,
		storyId,
		renderer,
		options.extensions,
	);
	const policy = storyRendererWritePolicy(
		options.store,
		storyId,
		renderer,
		options.extensions,
		scope,
	);
	if (policy === null || declaredPolicy === null) {
		throw new HttpError(
			403,
			"forbidden",
			`未知或已关闭的楼层渲染器：${renderer}`,
		);
	}
	requireSandboxBridgeCapability({
		store: options.store,
		storyId,
		renderer,
		capability: "writeState",
		permissions: declaredPolicy.permissions,
		nodeId: node.id,
	});
	let path: string[];
	let op: "set" | "delete";
	try {
		path = writePath(write.path);
		if (write.op !== "set" && write.op !== "delete") {
			throw new Error("write.op 只能是 set 或 delete");
		}
		op = write.op;
		if (op === "delete" && write.value !== undefined) {
			throw new Error("write.op 为 delete 时不能携带 value");
		}
		if (op === "set") assertJsonValue(write.value, "write.value");
	} catch (error) {
		recordSandboxRejection(options.store, {
			storyId,
			nodeId: node.id,
			renderer,
			kind: "bridge",
			target: "writeState",
			reason: error instanceof Error ? error.message : String(error),
		});
		throw toBadRequest(error, "write");
	}
	// 统一走受守结算网关：不再伪造 source: "player"，强制服从祖先玩家锁与写域前缀隔离（§2.2、I16）。
	const outcome = commitGuardedLedgerWrites(options.store, {
		storyId,
		nodeId: node.id,
		priority: "rule_extension",
		source: "settler",
		allowedPrefixes: policy.allowedStatePrefixes,
		writer: `楼层渲染插件 ${renderer}`,
		proposals: [
			op === "set"
				? {
						path,
						op,
						value: write.value,
						reason: `楼层渲染插件 ${renderer} 写入`,
					}
				: {
						path,
						op,
						reason: `楼层渲染插件 ${renderer} 写入`,
					},
		],
	});
	const rejection = outcome.rejected[0];
	if (rejection !== undefined) {
		recordSandboxRejection(options.store, {
			storyId,
			nodeId: node.id,
			renderer,
			kind: "bridge",
			target: "writeState",
			reason: rejection.reason,
		});
		if (rejection.code === "scope_violation") {
			throw new HttpError(403, "forbidden", rejection.reason, {
				code: rejection.code,
				path: rejection.path,
			});
		}
		if (
			rejection.code === "player_lock" ||
			rejection.code === "priority_conflict"
		) {
			throw new HttpError(409, "conflict", rejection.reason, {
				code: rejection.code,
				path: rejection.path,
			});
		}
		throw toBadRequest(new Error(rejection.reason), "write");
	}
	const result: SandboxStateWriteResult = {
		storyId,
		nodeId: node.id,
		written: outcome.accepted.length,
	};
	sendJson(res, 200, result);
}

/** 写入只接受台账命名空间：一条事实只能落在唯一的台账里（I12）。 */
function writePath(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error("write.path 必须是非空数组");
	}
	return value.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`write.path[${index}] 必须是非空字符串`);
		}
		return segment;
	});
}
