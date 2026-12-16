import { useEffect, useRef } from "react";
import { api } from "../api";
import { useToast } from "../lib/toast";
import { chatImportSummary, withImportNotices } from "./chat-import-summary";

export interface AndroidShareBridge {
	consumePendingImport?: () => string | null | undefined;
}

declare global {
	interface Window {
		DramaticerShare?: AndroidShareBridge;
	}
}

export interface AndroidShareImportResult {
	readonly storyId: string | null;
	readonly title?: string;
	readonly message: string;
}

type RawShareJson = {
	readonly error?: string;
	readonly name?: string;
	readonly mime?: string;
	readonly base64?: string;
};

function base64ToBytes(base64: string): Uint8Array {
	const bin = atob(base64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
	return out;
}

const decodeUtf8 = (b64: string) =>
	new TextDecoder("utf-8").decode(base64ToBytes(b64));

export async function processAndroidSharedImport(
	rawJson: string,
): Promise<AndroidShareImportResult | null> {
	const parsed = JSON.parse(rawJson) as RawShareJson | null;
	if (!parsed || typeof parsed !== "object") {
		throw new Error("分享文件载荷无效");
	}
	if (typeof parsed.error === "string") throw new Error(parsed.error);
	const fileName = typeof parsed.name === "string" ? parsed.name.trim() : "";
	const mime =
		typeof parsed.mime === "string" ? parsed.mime.trim().toLowerCase() : "";
	const base64 = typeof parsed.base64 === "string" ? parsed.base64.trim() : "";
	if (!base64) throw new Error("分享文件内容为空，无法导入");

	const lower = fileName.toLowerCase();
	if (lower.endsWith(".dramaticer.zip")) {
		const res = await api.importStoryPack(base64ToBytes(base64));
		return {
			storyId: res.story.id,
			title: res.story.title,
			message: `已导入故事包「${res.story.title}」`,
		};
	}
	const cardFormat =
		lower.endsWith(".png") || mime === "image/png"
			? "png"
			: lower.endsWith(".charx")
				? "charx"
				: lower.endsWith(".json") || mime === "application/json"
					? "json"
					: null;
	if (cardFormat !== null) {
		const data = cardFormat === "json" ? decodeUtf8(base64) : base64;
		const res = await api.createStoryFromCard({
			card: { format: cardFormat, data },
		});
		return {
			storyId: res.story.id,
			title: res.story.title,
			message: `已导入角色卡「${res.story.title}」`,
		};
	}
	if (
		lower.endsWith(".jsonl") ||
		mime === "application/x-ndjson" ||
		mime === "application/jsonl"
	) {
		const res = await api.importChat({ content: decodeUtf8(base64) });
		return {
			storyId: res.story.id,
			title: res.story.title,
			message: chatImportSummary(res),
		};
	}
	const isGzip = lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
	const isZip =
		lower.endsWith(".zip") ||
		mime === "application/zip" ||
		mime === "application/x-zip-compressed";
	if (isGzip || isZip) {
		const res = await api.importStArchive(base64ToBytes(base64), {
			dryRun: false,
			contentType: isGzip ? "application/gzip" : "application/zip",
		});
		const ids = res.imported?.storyIds ?? [];
		return {
			storyId: ids[0] ?? null,
			message: withImportNotices(
				`已导入备份归档（${ids.length} 个故事）`,
				res.manifest.warnings,
			),
		};
	}
	throw new Error(`暂不支持的分享文件格式：${fileName || mime || "未知"}`);
}

export function useAndroidShareBridge(
	active: boolean,
	onSharedImport?: (result: AndroidShareImportResult) => void,
): void {
	const toast = useToast();
	const callbackRef = useRef(onSharedImport);
	const toastRef = useRef(toast);
	const busyRef = useRef(false);
	callbackRef.current = onSharedImport;
	toastRef.current = toast;

	// G7：全局 window.addEventListener 严格受 active 守卫。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		let cancelled = false;
		const consumeAndImport = async () => {
			const raw = window.DramaticerShare?.consumePendingImport?.();
			if (!raw || busyRef.current) return;
			busyRef.current = true;
			try {
				const result = await processAndroidSharedImport(raw);
				if (!cancelled && result) callbackRef.current?.(result);
			} catch (err) {
				if (!cancelled)
					toastRef.current(
						err instanceof Error ? err.message : "导入分享文件失败",
					);
			} finally {
				busyRef.current = false;
			}
		};
		const onSharedEvent = () => void consumeAndImport();
		window.addEventListener("dramaticer:shared-import", onSharedEvent);
		void consumeAndImport();
		return () => {
			cancelled = true;
			window.removeEventListener("dramaticer:shared-import", onSharedEvent);
		};
	}, [active]);
}
