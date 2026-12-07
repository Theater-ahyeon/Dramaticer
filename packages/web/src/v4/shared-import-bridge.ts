/**
 * Android 系统分享（ACTION_SEND / ACTION_VIEW）前端薄桥：
 * - 通过原生注入的 `window.DramaticerShare.consumePendingImport()` 一次性消费已暂存文件；
 * - 监听 `dramaticer:shared-import` 事件，并在初始化时主动检查一次待消费文件（覆盖冷启动与热启动竞态）；
 * - 失败绝不静默，统一返回明确中文错误提示供界面 Toast 展示。
 */

export const SHARED_IMPORT_EVENT = "dramaticer:shared-import";
export const MAX_SHARED_IMPORT_BYTES = 64 * 1024 * 1024;

export type SharedImportTargetMode = "card" | "pack" | "chat";

export interface NativeSharedImportPayload {
	readonly name?: string;
	readonly mime?: string;
	readonly base64?: string;
	readonly error?: string;
}

export interface DramaticerShareBridge {
	consumePendingImport(): string | NativeSharedImportPayload | null | undefined;
}

declare global {
	interface Window {
		DramaticerShare?: DramaticerShareBridge;
	}
}

export interface SharedImportWindow {
	readonly DramaticerShare?: DramaticerShareBridge;
	addEventListener(type: string, listener: EventListener): void;
	removeEventListener(type: string, listener: EventListener): void;
}

export type SharedImportOutcome =
	| {
			readonly kind: "ok";
			readonly mode: SharedImportTargetMode;
			readonly file: File;
	  }
	| {
			readonly kind: "error";
			readonly message: string;
	  };

const UNSUPPORTED_FORMAT_MESSAGE =
	"暂不支持此分享文件格式；支持角色卡（.png/.json/.charx）、聊天记录（.jsonl）或故事包（.dramaticer.zip）";

function normalizeMime(raw: string | undefined): string {
	if (typeof raw !== "string") return "";
	const semi = raw.indexOf(";");
	return (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
}

function inferExtensionFromMime(mime: string): string {
	switch (mime) {
		case "image/png":
			return ".png";
		case "application/json":
			return ".json";
		case "application/zip":
		case "application/x-zip-compressed":
			return ".zip";
		case "application/x-ndjson":
		case "application/jsonl":
			return ".jsonl";
		default:
			return mime.endsWith("+json") ? ".json" : "";
	}
}

function resolveMimeForFile(fileName: string, rawMime?: string): string {
	const lower = fileName.toLowerCase();
	if (lower.endsWith(".png")) return "image/png";
	if (lower.endsWith(".json")) return "application/json";
	if (lower.endsWith(".charx") || lower.endsWith(".zip")) {
		return "application/zip";
	}
	if (lower.endsWith(".jsonl")) return "application/x-ndjson";
	const clean = normalizeMime(rawMime);
	return clean.length > 0 ? clean : "application/octet-stream";
}

export function sanitizeSharedFileName(
	rawName: string | undefined,
	rawMime?: string,
): string {
	const mime = normalizeMime(rawMime);
	let name = typeof rawName === "string" ? rawName.trim() : "";
	const slashIdx = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
	if (slashIdx >= 0) {
		name = name.slice(slashIdx + 1);
	}
	name = name
		.replace(/\0/g, "")
		.replace(/\.\.+/g, ".")
		.replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
		.replace(/^\.+/, "")
		.trim();
	const ext = inferExtensionFromMime(mime);
	if (name.length === 0) {
		return `shared-import${ext}`;
	}
	const dot = name.lastIndexOf(".");
	if ((dot <= 0 || dot === name.length - 1) && ext.length > 0) {
		name = `${name}${ext}`;
	}
	if (name.length > 120) {
		const extDot = name.lastIndexOf(".");
		if (extDot > 0 && name.length - extDot <= 20) {
			const suffix = name.slice(extDot);
			name = `${name.slice(0, 120 - suffix.length)}${suffix}`;
		} else {
			name = name.slice(0, 120);
		}
	}
	return name;
}

export function detectSharedImportMode(
	fileName: string,
	rawMime?: string,
): SharedImportTargetMode | null {
	const lower = fileName.trim().toLowerCase();
	if (lower.endsWith(".zip")) return "pack";
	if (lower.endsWith(".jsonl")) return "chat";
	if (
		lower.endsWith(".png") ||
		lower.endsWith(".json") ||
		lower.endsWith(".charx")
	) {
		return "card";
	}
	const mime = normalizeMime(rawMime);
	if (mime === "image/png" || mime === "application/json") return "card";
	if (mime === "application/zip" || mime === "application/x-zip-compressed") {
		return "pack";
	}
	if (mime === "application/x-ndjson" || mime === "application/jsonl") {
		return "chat";
	}
	return null;
}

export function decodeBase64ToBytes(rawBase64: string): Uint8Array {
	const commaIdx = rawBase64.startsWith("data:") ? rawBase64.indexOf(",") : -1;
	const pure = (commaIdx >= 0 ? rawBase64.slice(commaIdx + 1) : rawBase64)
		.replace(/\s+/g, "")
		.trim();
	if (pure.length === 0) {
		throw new Error("分享文件内容为空，无法导入");
	}
	// 先按 base64 字符长度快速拦截超限，避免大字符串解码导致内存峰值。
	const estimatedBytes = Math.floor((pure.length * 3) / 4);
	if (estimatedBytes > MAX_SHARED_IMPORT_BYTES + 4) {
		throw new Error("分享文件超过 64 MiB 上限，无法导入");
	}
	let binary: string;
	try {
		binary = atob(pure);
	} catch {
		throw new Error("分享文件编码损坏，无法解析");
	}
	if (binary.length === 0) {
		throw new Error("分享文件内容为空，无法导入");
	}
	if (binary.length > MAX_SHARED_IMPORT_BYTES) {
		throw new Error("分享文件超过 64 MiB 上限，无法导入");
	}
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function parseSharedImportPayload(
	raw: string | NativeSharedImportPayload | null | undefined,
): SharedImportOutcome | null {
	if (raw === null || raw === undefined) return null;
	let payload: unknown = raw;
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (trimmed.length === 0) return null;
		try {
			payload = JSON.parse(trimmed);
		} catch {
			return {
				kind: "error",
				message: "读取系统分享文件失败：数据格式损坏",
			};
		}
	}
	if (typeof payload !== "object" || payload === null) {
		return {
			kind: "error",
			message: "读取系统分享文件失败：数据格式无效",
		};
	}
	const record = payload as NativeSharedImportPayload;
	if (typeof record.error === "string" && record.error.trim().length > 0) {
		return { kind: "error", message: record.error.trim() };
	}
	if (typeof record.base64 !== "string" || record.base64.trim().length === 0) {
		return { kind: "error", message: "分享文件内容为空，无法导入" };
	}
	const safeName = sanitizeSharedFileName(record.name, record.mime);
	const mode = detectSharedImportMode(safeName, record.mime);
	if (mode === null) {
		return { kind: "error", message: UNSUPPORTED_FORMAT_MESSAGE };
	}
	try {
		const bytes = decodeBase64ToBytes(record.base64);
		const mime = resolveMimeForFile(safeName, record.mime);
		const fileBytes = new Uint8Array(bytes.byteLength);
		fileBytes.set(bytes);
		const file = new File([fileBytes], safeName, { type: mime });
		return { kind: "ok", mode, file };
	} catch (error: unknown) {
		const message =
			error instanceof Error && error.message.trim().length > 0
				? error.message
				: "读取系统分享文件失败，请重试";
		return { kind: "error", message };
	}
}

export function consumePendingSharedImport(
	win: SharedImportWindow | null = typeof window === "undefined"
		? null
		: window,
): SharedImportOutcome | null {
	const bridge = win?.DramaticerShare;
	if (
		bridge === undefined ||
		typeof bridge.consumePendingImport !== "function"
	) {
		return null;
	}
	let raw: string | NativeSharedImportPayload | null | undefined;
	try {
		raw = bridge.consumePendingImport();
	} catch {
		return { kind: "error", message: "读取系统分享文件失败，请重试" };
	}
	return parseSharedImportPayload(raw);
}

export function subscribeSharedImport(
	onOutcome: (outcome: SharedImportOutcome) => void,
	win: SharedImportWindow | null = typeof window === "undefined"
		? null
		: window,
): () => void {
	if (win === null) return () => {};
	const check = () => {
		const outcome = consumePendingSharedImport(win);
		if (outcome !== null) {
			onOutcome(outcome);
		}
	};
	win.addEventListener(SHARED_IMPORT_EVENT, check);
	check();
	return () => {
		win.removeEventListener(SHARED_IMPORT_EVENT, check);
	};
}

export function sharedImportToastText(outcome: SharedImportOutcome): string {
	if (outcome.kind === "error") {
		return outcome.message;
	}
	const kindLabel =
		outcome.mode === "pack"
			? "故事包"
			: outcome.mode === "chat"
				? "聊天记录"
				: "角色卡";
	return `已接收分享的${kindLabel}「${outcome.file.name}」，请确认导入`;
}
