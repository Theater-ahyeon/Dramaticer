import type { ImportCharacterCard } from "@dramaticer/protocol";

export const CARD_FILE_ACCEPT =
	".png,.json,.charx,image/png,application/json,application/zip";

export function isCardFileName(fileName: string): boolean {
	return /\.(png|json|charx)$/i.test(fileName);
}

export function toBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000;
	let binary = "";
	for (let index = 0; index < bytes.length; index += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
	}
	return btoa(binary);
}

/** 单一权威角色卡文件读取器：统一支持 PNG / JSON / CharX（CCv3 ZIP）。 */
export async function readCardFile(file: File): Promise<ImportCharacterCard> {
	const name = file.name.toLowerCase();
	if (name.endsWith(".png")) {
		return {
			format: "png",
			data: toBase64(new Uint8Array(await file.arrayBuffer())),
		};
	}
	if (name.endsWith(".charx")) {
		return {
			format: "charx",
			data: toBase64(new Uint8Array(await file.arrayBuffer())),
		};
	}
	if (name.endsWith(".json")) {
		return { format: "json", data: await file.text() };
	}
	throw new Error("角色卡仅支持 PNG、JSON 或 CharX 文件");
}
