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
