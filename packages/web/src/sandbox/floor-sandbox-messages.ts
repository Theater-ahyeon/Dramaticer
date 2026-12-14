import type { SandboxOverlayDescriptor } from "@dramaticer/protocol";
import { MAX_SANDBOX_HEIGHT, clampSandboxHeight } from "./sandbox";
import type { SandboxCryptoVerifyPayload } from "./sandbox-crypto-bridge";
import type {
	SandboxChatSlot,
	SandboxFloatingWidget,
} from "./story-sandbox-sync";

/** 父页面与楼层沙箱交换的文本上限与结构化 JSON 桥载荷上限。 */
export const MAX_FLOOR_BRIDGE_TEXT = 16_384;
export const MAX_SANDBOX_BRIDGE_JSON_BYTES = 512 * 1024;
export const MAX_FLOOR_VIOLATION_LENGTH = 500;

export type FloorSandboxMessage =
	| { readonly kind: "ready" }
	| { readonly kind: "height"; readonly height: number }
	| {
			readonly kind: "bridge";
			readonly id: number;
			readonly method: string;
			readonly args: readonly unknown[];
	  }
	| {
			readonly kind: "violation";
			readonly rejection: "bridge" | "network";
			readonly target: string;
			readonly reason: string;
	  }
	| {
			readonly kind: "storage";
			readonly scope: "local" | "session";
			readonly op: "set" | "remove" | "clear";
			readonly key?: string;
			readonly value?: string;
	  }
	| { readonly kind: "storage-flush" }
	| {
			readonly kind: "prompts";
			readonly id: number;
			readonly op: "inject" | "uninject" | "list";
			readonly payload: unknown;
	  }
	| {
			readonly kind: "runtime-error";
			readonly scriptName: string;
			readonly message: string;
			readonly code: "security" | "eval" | "script";
	  }
	| { readonly kind: "ui-mounted"; readonly mounted: boolean }
	| {
			readonly kind: "crypto";
			readonly id: number;
			readonly payload: SandboxCryptoVerifyPayload;
	  }
	| {
			readonly kind: "toast";
			readonly level: "success" | "info" | "warning" | "error";
			readonly title: string;
			readonly message: string;
			readonly timeOut: number;
	  }
	| {
			readonly kind: "script-buttons";
			readonly buttons: readonly {
				readonly scriptId: string;
				readonly name: string;
			}[];
	  }
	| {
			readonly kind: "chat-slot";
			readonly slots: readonly SandboxChatSlot[];
	  }
	| {
			readonly kind: "floating-widgets";
			readonly widgets: readonly SandboxFloatingWidget[];
	  }
	| {
			readonly kind: "snapshot";
			readonly html: string;
			readonly height: number;
	  }
	| {
			readonly kind: "slash-result";
			readonly id: number;
			readonly ok: boolean;
			readonly value?: string;
			readonly error?: string;
	  };

function jsonByteLength(value: unknown): number {
	try {
		const encoded = JSON.stringify(value);
		if (encoded === undefined) return 0;
		return new TextEncoder().encode(encoded).byteLength;
	} catch {
		return MAX_SANDBOX_BRIDGE_JSON_BYTES + 1;
	}
}

export function normalizeOverlayDescriptors(
	value: unknown,
): SandboxOverlayDescriptor[] {
	const list = Array.isArray(value) ? value : [value];
	const out: SandboxOverlayDescriptor[] = [];
	const seen = new Set<string>();
	for (const item of list.slice(0, 16)) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			continue;
		}
		const obj = item as Record<string, unknown>;
		const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 64) : "";
		const label =
			typeof obj.label === "string" ? obj.label.trim().slice(0, 40) : "";
		if (id === "" || label === "" || seen.has(id)) continue;
		seen.add(id);
		const icon =
			typeof obj.icon === "string" && obj.icon.trim() !== ""
				? obj.icon.trim().slice(0, 16)
				: undefined;
		const badge =
			typeof obj.badge === "string" && obj.badge.trim() !== ""
				? obj.badge.trim().slice(0, 16)
				: undefined;
		out.push({
			id,
			label,
			...(icon === undefined ? {} : { icon }),
			...(badge === undefined ? {} : { badge }),
		});
	}
	return out;
}

/** 只认固定形状与体积上限（512 KB JSON）：其它消息一律忽略，不做反射式转发。 */
export function parseFloorSandboxMessage(
	value: unknown,
): FloorSandboxMessage | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const message = value as {
		readonly type?: unknown;
		readonly height?: unknown;
		readonly id?: unknown;
		readonly method?: unknown;
		readonly args?: unknown;
		readonly kind?: unknown;
		readonly target?: unknown;
		readonly reason?: unknown;
		readonly scope?: unknown;
		readonly op?: unknown;
		readonly key?: unknown;
		readonly value?: unknown;
		readonly ok?: unknown;
		readonly error?: unknown;
		readonly payload?: unknown;
		readonly scriptName?: unknown;
		readonly message?: unknown;
		readonly code?: unknown;
		readonly mounted?: unknown;
		readonly title?: unknown;
		readonly timeOut?: unknown;
		readonly buttons?: unknown;
		readonly slots?: unknown;
		readonly widgets?: unknown;
		readonly html?: unknown;
	};
	switch (message.type) {
		case "floor:ready":
			return { kind: "ready" };
		case "floor:height": {
			const height = message.height;
			if (typeof height !== "number" || !Number.isFinite(height)) return null;
			if (height < 0 || height > MAX_SANDBOX_HEIGHT) return null;
			return { kind: "height", height: clampSandboxHeight(height) };
		}
		case "floor:bridge": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			const method = message.method;
			if (
				typeof method !== "string" ||
				method.length === 0 ||
				method.length > 64
			) {
				return null;
			}
			if (!Array.isArray(message.args) || message.args.length > 8) return null;
			if (jsonByteLength(message.args) > MAX_SANDBOX_BRIDGE_JSON_BYTES) {
				return null;
			}
			return { kind: "bridge", id, method, args: message.args };
		}
		case "floor:violation": {
			if (message.kind !== "bridge" && message.kind !== "network") return null;
			const target = message.target;
			const reason = message.reason;
			if (typeof target !== "string" || typeof reason !== "string") return null;
			return {
				kind: "violation",
				rejection: message.kind,
				target: target.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
				reason: reason.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
			};
		}
		case "floor:storage": {
			if (message.scope !== "local" && message.scope !== "session") return null;
			if (
				message.op !== "set" &&
				message.op !== "remove" &&
				message.op !== "clear"
			) {
				return null;
			}
			if (message.op !== "clear") {
				if (typeof message.key !== "string" || message.key.length === 0) {
					return null;
				}
			}
			if (message.op === "set") {
				if (typeof message.value !== "string") return null;
				if (
					jsonByteLength({ key: message.key, value: message.value }) >
					MAX_SANDBOX_BRIDGE_JSON_BYTES
				) {
					return null;
				}
			}
			return {
				kind: "storage",
				scope: message.scope,
				op: message.op,
				...(typeof message.key === "string" ? { key: message.key } : {}),
				...(typeof message.value === "string" ? { value: message.value } : {}),
			};
		}
		case "floor:storage-flush":
			return { kind: "storage-flush" };
		case "floor:prompts": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			if (
				message.op !== "inject" &&
				message.op !== "uninject" &&
				message.op !== "list"
			) {
				return null;
			}
			if (jsonByteLength(message.payload) > MAX_SANDBOX_BRIDGE_JSON_BYTES) {
				return null;
			}
			return {
				kind: "prompts",
				id,
				op: message.op,
				payload: message.payload,
			};
		}
		case "floor:runtime-error": {
			const errMsg = message.message;
			if (typeof errMsg !== "string" || errMsg.trim().length === 0) return null;
			const scriptName =
				typeof message.scriptName === "string"
					? message.scriptName.slice(0, 120)
					: "";
			const code =
				message.code === "security" || message.code === "eval"
					? message.code
					: "script";
			return {
				kind: "runtime-error",
				scriptName,
				message: errMsg.slice(0, MAX_FLOOR_VIOLATION_LENGTH),
				code,
			};
		}
		case "floor:ui-mounted": {
			if (typeof message.mounted !== "boolean") return null;
			return { kind: "ui-mounted", mounted: message.mounted };
		}
		case "floor:crypto": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			const payload = message.payload;
			if (
				typeof payload !== "object" ||
				payload === null ||
				Array.isArray(payload) ||
				jsonByteLength(payload) > MAX_SANDBOX_BRIDGE_JSON_BYTES
			) {
				return null;
			}
			const op = (payload as { readonly op?: unknown }).op;
			if (op !== "digest" && op !== "verify") return null;
			return {
				kind: "crypto",
				id,
				payload: payload as SandboxCryptoVerifyPayload,
			};
		}
		case "floor:toast": {
			const msg =
				typeof message.message === "string" ? message.message.trim() : "";
			const title =
				typeof message.title === "string" ? message.title.trim() : "";
			if (msg.length === 0 && title.length === 0) return null;
			const level =
				message.kind === "success" ||
				message.kind === "warning" ||
				message.kind === "error"
					? message.kind
					: "info";
			const rawTimeout =
				typeof message.timeOut === "number" && Number.isFinite(message.timeOut)
					? message.timeOut
					: 3200;
			return {
				kind: "toast",
				level,
				title: title.slice(0, 120),
				message: msg.slice(0, 260),
				timeOut: Math.max(800, Math.min(rawTimeout, 4000)),
			};
		}
		case "floor:script-buttons": {
			if (!Array.isArray(message.buttons)) return null;
			const buttons: { readonly scriptId: string; readonly name: string }[] =
				[];
			const seen = new Set<string>();
			for (const rawBtn of message.buttons.slice(0, 24)) {
				if (
					typeof rawBtn !== "object" ||
					rawBtn === null ||
					Array.isArray(rawBtn)
				) {
					continue;
				}
				const obj = rawBtn as {
					readonly scriptId?: unknown;
					readonly name?: unknown;
				};
				const name =
					typeof obj.name === "string" ? obj.name.trim().slice(0, 48) : "";
				const scriptId =
					typeof obj.scriptId === "string"
						? obj.scriptId.trim().slice(0, 96)
						: "";
				if (name.length === 0) continue;
				const dedupKey = `${scriptId}::${name}`;
				if (seen.has(dedupKey)) continue;
				seen.add(dedupKey);
				buttons.push({ scriptId, name });
			}
			return { kind: "script-buttons", buttons };
		}
		case "floor:chat-slot": {
			if (!Array.isArray(message.slots)) return null;
			const slots: SandboxChatSlot[] = [];
			const seen = new Set<number>();
			for (const rawSlot of message.slots.slice(0, 8)) {
				if (
					typeof rawSlot !== "object" ||
					rawSlot === null ||
					Array.isArray(rawSlot)
				) {
					continue;
				}
				const obj = rawSlot as {
					readonly messageId?: unknown;
					readonly nodeId?: unknown;
					readonly height?: unknown;
				};
				const messageId = obj.messageId;
				if (
					typeof messageId !== "number" ||
					!Number.isInteger(messageId) ||
					messageId < 0 ||
					seen.has(messageId)
				) {
					continue;
				}
				seen.add(messageId);
				const nodeId =
					typeof obj.nodeId === "string" ? obj.nodeId.trim().slice(0, 128) : "";
				const rawH =
					typeof obj.height === "number" && Number.isFinite(obj.height)
						? obj.height
						: 480;
				slots.push({
					messageId,
					nodeId,
					height: clampSandboxHeight(Math.max(160, Math.ceil(rawH))),
				});
			}
			return { kind: "chat-slot", slots };
		}
		case "floor:floating-widgets": {
			if (!Array.isArray(message.widgets)) return null;
			const widgets: SandboxFloatingWidget[] = [];
			const seen = new Set<string>();
			for (const rawW of message.widgets.slice(0, 6)) {
				if (typeof rawW !== "object" || rawW === null || Array.isArray(rawW)) {
					continue;
				}
				const obj = rawW as {
					readonly id?: unknown;
					readonly label?: unknown;
					readonly badge?: unknown;
				};
				const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 80) : "";
				const label =
					typeof obj.label === "string" ? obj.label.trim().slice(0, 28) : "";
				if (id.length === 0 || label.length === 0 || seen.has(id)) continue;
				seen.add(id);
				const badge =
					typeof obj.badge === "string" && obj.badge.trim().length > 0
						? obj.badge.trim().slice(0, 10)
						: undefined;
				widgets.push({
					id,
					label,
					...(badge === undefined ? {} : { badge }),
				});
			}
			return { kind: "floating-widgets", widgets };
		}
		case "floor:snapshot": {
			const html = typeof message.html === "string" ? message.html : "";
			if (html.length === 0 || html.length > MAX_SANDBOX_BRIDGE_JSON_BYTES) {
				return null;
			}
			const rawH =
				typeof message.height === "number" && Number.isFinite(message.height)
					? message.height
					: 240;
			return {
				kind: "snapshot",
				html,
				height: clampSandboxHeight(rawH),
			};
		}
		case "floor:slash-result": {
			const id = message.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
				return null;
			}
			const ok = message.ok === true;
			const value =
				typeof message.value === "string"
					? message.value.slice(0, MAX_FLOOR_BRIDGE_TEXT)
					: undefined;
			const error =
				typeof message.error === "string"
					? message.error.slice(0, MAX_FLOOR_VIOLATION_LENGTH)
					: undefined;
			return {
				kind: "slash-result",
				id,
				ok,
				...(value !== undefined ? { value } : {}),
				...(error !== undefined ? { error } : {}),
			};
		}
		default:
			return null;
	}
}

/** 被体积上限或格式门禁拒收但带合法请求 `id` 的桥/加密/提示词消息，回绝 Promise 避免沙箱永久挂起。 */
export function extractRejectedRequestId(value: unknown): number | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const msg = value as { readonly type?: unknown; readonly id?: unknown };
	if (
		msg.type !== "floor:bridge" &&
		msg.type !== "floor:crypto" &&
		msg.type !== "floor:prompts"
	) {
		return null;
	}
	return typeof msg.id === "number" && Number.isInteger(msg.id) && msg.id >= 1
		? msg.id
		: null;
}
