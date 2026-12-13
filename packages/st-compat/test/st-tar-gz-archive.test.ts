import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	StArchiveSecurityError,
	extractTarGzStArchiveSafely,
	importStArchive,
	scanStArchive,
} from "../src/index.js";

interface SyntheticTarEntry {
	readonly name: string;
	readonly data: Uint8Array;
	readonly typeFlag?: string;
}

function writeOctal(
	buf: Uint8Array,
	offset: number,
	length: number,
	value: number,
): void {
	const str = value.toString(8).padStart(length - 1, "0");
	const bytes = Buffer.from(str, "ascii");
	buf.set(bytes.subarray(0, length - 1), offset);
	buf[offset + length - 1] = 0;
}

function buildTarGz(entries: readonly SyntheticTarEntry[]): Uint8Array {
	const encoder = new TextEncoder();
	const blocks: Uint8Array[] = [];

	for (const entry of entries) {
		const header = new Uint8Array(512);
		let namePart = entry.name;
		let prefixPart = "";
		if (Buffer.byteLength(entry.name, "utf8") > 99) {
			const slash = entry.name.lastIndexOf("/");
			if (slash > 0) {
				prefixPart = entry.name.slice(0, slash);
				namePart = entry.name.slice(slash + 1);
			}
		}
		const nameBytes = encoder.encode(namePart);
		header.set(nameBytes.subarray(0, 100), 0);
		writeOctal(header, 100, 8, 0o644);
		writeOctal(header, 108, 8, 0);
		writeOctal(header, 116, 8, 0);
		writeOctal(header, 124, 12, entry.data.byteLength);
		writeOctal(header, 136, 12, 1_700_000_000);
		header.fill(0x20, 148, 156);
		header[156] = (entry.typeFlag ?? "0").charCodeAt(0);
		header.set(encoder.encode("ustar\0"), 257);
		header.set(encoder.encode("00"), 263);
		if (prefixPart.length > 0) {
			header.set(encoder.encode(prefixPart).subarray(0, 155), 345);
		}
		let checksum = 0;
		for (let i = 0; i < 512; i += 1) {
			checksum += header[i] ?? 0;
		}
		writeOctal(header, 148, 7, checksum);
		header[155] = 0x20;
		blocks.push(header);

		if (entry.data.byteLength > 0) {
			const paddedLen = Math.ceil(entry.data.byteLength / 512) * 512;
			const body = new Uint8Array(paddedLen);
			body.set(entry.data, 0);
			blocks.push(body);
		}
	}

	blocks.push(new Uint8Array(1024));
	const totalLen = blocks.reduce((sum, b) => sum + b.byteLength, 0);
	const tar = new Uint8Array(totalLen);
	let offset = 0;
	for (const b of blocks) {
		tar.set(b, offset);
		offset += b.byteLength;
	}
	return new Uint8Array(gzipSync(tar));
}

function buildSyntheticTarGzArchive(): Uint8Array {
	const enc = new TextEncoder();
	const cardJson = JSON.stringify({
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name: "Lyra",
			description: "雾港档案馆管理员",
			first_mes: "欢迎来到雾港。",
			tags: ["悬疑"],
		},
	});
	const chatHeader = JSON.stringify({
		user_name: "旅人",
		character_name: "Lyra",
		chat_metadata: {
			LWB_weather: "大雾",
			qrf_plot: {
				title: "雾港失踪案",
				summary: "追查丢失的航行日志",
				beats: [{ title: "线索一", content: "询问值夜人" }],
			},
		},
	});
	const msg0 = JSON.stringify({
		name: "旅人",
		is_user: true,
		mes: "我推开档案馆的木门。",
		send_date: "2026-01-01T10:00:00.000Z",
	});
	const msg1 = JSON.stringify({
		name: "Lyra",
		is_user: false,
		mes: "她点亮煤油灯，取出一卷泛黄的海图。",
		send_date: "2026-01-01T10:01:00.000Z",
		extra: {
			reasoning: "需要先点题，再出示关键道具。",
		},
	});
	const worldbookJson = JSON.stringify({
		entries: {
			"0": {
				uid: 0,
				key: ["雾港"],
				comment: "雾港概况",
				content: "常年被浓雾笼罩的港口。",
				order: 100,
				position: 0,
				disable: false,
			},
		},
	});
	const regexJson = JSON.stringify([
		{
			id: "rx-redos",
			scriptName: "高危 ReDoS 规则",
			findRegex: "/(a+)+$/",
			replaceString: "",
			placement: [2],
			disabled: false,
			markdownOnly: true,
		},
	]);

	return buildTarGz([
		{
			name: "./default-user/characters/lyra.json",
			data: enc.encode(cardJson),
		},
		{
			name: "./default-user/chats/Lyra/session-1.jsonl",
			data: enc.encode(`${chatHeader}\n${msg0}\n${msg1}\n`),
		},
		{
			name: "./default-user/worlds/harbor-lore.json",
			data: enc.encode(worldbookJson),
		},
		{
			name: "./default-user/regex/cleanups.json",
			data: enc.encode(regexJson),
		},
	]);
}

describe("ST .tar.gz 归档解包、预检与安全拦截", () => {
	it("支持扫描与正式导入 .tar.gz ST 备份，保留 reasoning 与 Tier B 抢救并禁用高危正则", async () => {
		const archiveBytes = buildSyntheticTarGzArchive();
		const scan = await scanStArchive(archiveBytes);
		expect(scan.manifest.counts).toMatchObject({
			characterCards: 1,
			chats: 1,
			matchedChats: 1,
			worldbooks: 1,
			regexScripts: 1,
		});
		expect(scan.manifest.tierBPreview).toMatchObject({
			reasoningFloors: 1,
			lwbChats: 1,
			qrfPlotChats: 1,
		});
		expect(scan.manifest.riskSummary.redosRegexScripts).toHaveLength(1);

		const mediaDir = mkdtempSync(join(import.meta.dirname, ".tmp-st-targz-"));
		onTestFinished(() => {
			rmSync(mediaDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const store = StoryStore.open(":memory:", { mediaDir });
		onTestFinished(() => store.close());

		const dryRun = await importStArchive(store, archiveBytes, { dryRun: true });
		expect(dryRun.dryRun).toBe(true);
		expect(dryRun.imported).toBeNull();
		expect(store.listStories()).toHaveLength(0);

		const committed = await importStArchive(store, archiveBytes, {
			dryRun: false,
			importBatchId: dryRun.importBatchId,
		});
		expect(committed.dryRun).toBe(false);
		expect(committed.imported?.storyIds).toHaveLength(1);
		expect(committed.imported?.characterProfileIds).toHaveLength(1);
		expect(committed.imported?.loreLibraryIds).toHaveLength(1);
		expect(committed.imported?.preservedReasoningFloors).toBe(1);
		expect(committed.imported?.rescuedOutlineStories).toBe(1);

		const storyId = committed.imported?.storyIds[0] ?? "";
		const head = store.getHead(storyId);
		expect(head?.raw).toBe("她点亮煤油灯，取出一卷泛黄的海图。");
		expect(store.getNodeMetadata(head?.id ?? "")?.native?.content).toEqual([
			{ type: "thinking", thinking: "需要先点题，再出示关键道具。" },
		]);
		const transforms = store.listTextTransforms();
		expect(transforms[0]?.disabled).toBe(true);
	});

	it("拦截路径穿越、符号链接与篡改校验和", () => {
		const enc = new TextEncoder();
		const traversal = buildTarGz([
			{ name: "../escape.json", data: enc.encode('{"evil":true}') },
		]);
		expect(() => extractTarGzStArchiveSafely(traversal)).toThrow(
			StArchiveSecurityError,
		);

		const absPath = buildTarGz([
			{ name: "/etc/passwd", data: enc.encode("root:x:0:0") },
		]);
		expect(() => extractTarGzStArchiveSafely(absPath)).toThrow(
			StArchiveSecurityError,
		);

		const symlink = buildTarGz([
			{
				name: "default-user/characters/evil.json",
				data: new Uint8Array(0),
				typeFlag: "2",
			},
		]);
		expect(() => extractTarGzStArchiveSafely(symlink)).toThrow(
			StArchiveSecurityError,
		);

		const capped = buildTarGz([
			{ name: "a.json", data: enc.encode("{}") },
			{ name: "b.json", data: enc.encode("{}") },
		]);
		expect(() =>
			extractTarGzStArchiveSafely(capped, { maxEntries: 1 }),
		).toThrow(StArchiveSecurityError);
	});

	it("正确按 UTF-8 字节长度解析含非 ASCII 路径的 PAX 扩展头并保留后续 size 记录", () => {
		const enc = new TextEncoder();
		const makePaxRecord = (key: string, value: string): string => {
			const tail = ` ${key}=${value}\n`;
			const baseBytes = Buffer.byteLength(tail, "utf8");
			let len = baseBytes + 1;
			while (len !== baseBytes + String(len).length) {
				len = baseBytes + String(len).length;
			}
			return `${len}${tail}`;
		};
		const utf8Path = "default-user/characters/雾港角色.json";
		const payloadBytes = enc.encode('{"name":"Lyra"}');
		const paxText =
			makePaxRecord("path", utf8Path) +
			makePaxRecord("size", String(payloadBytes.byteLength));
		const paxBuf = enc.encode(paxText);

		const makeHeader = (
			name: string,
			size: number,
			typeFlag: string,
		): Uint8Array => {
			const header = new Uint8Array(512);
			header.set(enc.encode(name).subarray(0, 100), 0);
			writeOctal(header, 100, 8, 0o644);
			writeOctal(header, 108, 8, 0);
			writeOctal(header, 116, 8, 0);
			writeOctal(header, 124, 12, size);
			writeOctal(header, 136, 12, 1_700_000_000);
			header.fill(0x20, 148, 156);
			header[156] = typeFlag.charCodeAt(0);
			header.set(enc.encode("ustar\0"), 257);
			header.set(enc.encode("00"), 263);
			let checksum = 0;
			for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
			writeOctal(header, 148, 7, checksum);
			header[155] = 0x20;
			return header;
		};
		const pad = (b: Uint8Array): Uint8Array => {
			const out = new Uint8Array(Math.ceil(b.byteLength / 512) * 512);
			out.set(b, 0);
			return out;
		};

		const chunks = [
			makeHeader("PaxHeader", paxBuf.byteLength, "x"),
			pad(paxBuf),
			makeHeader("fallback.json", payloadBytes.byteLength, "0"),
			pad(payloadBytes),
			new Uint8Array(1024),
		];
		const total = chunks.reduce((s, c) => s + c.byteLength, 0);
		const tar = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			tar.set(c, off);
			off += c.byteLength;
		}
		const gz = new Uint8Array(gzipSync(tar));
		const extracted = extractTarGzStArchiveSafely(gz);
		expect(extracted.has(utf8Path)).toBe(true);
		expect(new TextDecoder().decode(extracted.get(utf8Path))).toBe(
			'{"name":"Lyra"}',
		);

		// PAX 'x' 扩展头同样受 maxEntryBytes 约束
		expect(() =>
			extractTarGzStArchiveSafely(gz, { maxEntryBytes: paxBuf.byteLength - 1 }),
		).toThrow(StArchiveSecurityError);
	});
});
