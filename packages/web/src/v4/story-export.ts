import { api } from "../api";

export function downloadTextFile(
	fileName: string,
	content: string,
	mimeType: string,
): void {
	const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.rel = "noopener";
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadBinaryFile(
	fileName: string,
	bytes: Uint8Array,
	mimeType: string,
): void {
	const url = URL.createObjectURL(
		new Blob([new Uint8Array(bytes)], { type: mimeType }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.rel = "noopener";
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportStoryBookFile(storyId: string): Promise<void> {
	const book = await api.exportBook(storyId);
	downloadTextFile(book.fileName, book.markdown, "text/markdown;charset=utf-8");
}

export async function exportStoryChatFile(storyId: string): Promise<void> {
	const chat = await api.exportChat(storyId);
	downloadTextFile(
		chat.fileName,
		chat.content,
		"application/x-ndjson;charset=utf-8",
	);
}

export async function exportStoryPackFile(
	storyId: string,
	fallbackTitle?: string,
): Promise<void> {
	const downloaded = await api.exportStoryPack(storyId);
	const safeFallback = `${(fallbackTitle ?? storyId).replace(/[^\w\u4e00-\u9fff.-]+/g, "_")}.dramaticer.zip`;
	downloadBinaryFile(
		downloaded.filename ?? safeFallback,
		downloaded.bytes,
		"application/zip",
	);
}
