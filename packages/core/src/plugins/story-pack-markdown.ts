import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { RawSqlRow } from "../store/story-pack-io.js";

export const STORY_PACK_FORMAT = "dramaticer-story-pack" as const;
export const STORY_PACK_VERSION = 1 as const;

export const utf8Encode = (text: string): Uint8Array =>
	Buffer.from(text, "utf8");
export const utf8Decode = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("utf8");

export function safeSlug(input: string, fallback: string): string {
	const cleaned = input
		.trim()
		.replace(/[\\/:*?"<>|\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48);
	return cleaned.length > 0 ? cleaned : fallback;
}

export function isInsideDir(rootDir: string, targetPath: string): boolean {
	const relPath = relative(rootDir, targetPath);
	return (
		relPath.length > 0 &&
		relPath !== ".." &&
		!relPath.startsWith(`..${sep}`) &&
		!isAbsolute(relPath)
	);
}

export function extFromMediaType(mediaType: string, fallback = "png"): string {
	const slash = mediaType.indexOf("/");
	const sub = slash === -1 ? "" : mediaType.slice(slash + 1).toLowerCase();
	if (sub === "jpeg") return "jpg";
	if (/^[a-z0-9]{2,5}$/.test(sub)) return sub;
	return fallback;
}

export function splitFrontmatter(text: string): {
	readonly data: Record<string, unknown>;
	readonly body: string;
} {
	if (!text.startsWith("---\n")) {
		return { data: {}, body: text };
	}
	const endIdx = text.indexOf("\n---\n", 4);
	if (endIdx < 0) {
		return { data: {}, body: text };
	}
	const yamlBlock = text.slice(4, endIdx);
	const body = text.slice(endIdx + 5);
	const parsed: unknown = parseYaml(yamlBlock);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { data: {}, body };
	}
	return { data: parsed as Record<string, unknown>, body };
}

export function formatFrontmatter(
	data: Record<string, unknown>,
	body: string,
): string {
	const header = stringifyYaml(data).trimEnd();
	return `---\n${header}\n---\n\n${body}`;
}

const KNOWN_ENTITY_SECTION_HEADINGS = new Set([
	"简介",
	"公开档案",
	"深度档案",
	"秘密",
	"习惯",
]);

function makeSectionMarker(token: string | null, key: string): string {
	return token === null
		? `<!-- dramaticer:section:${key} -->`
		: `<!-- dramaticer:section:${token}:${key} -->`;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseMarkedEntitySections(
	body: string,
	token: string | null,
): Map<string, string> | null {
	const markerRe =
		token === null
			? /^<!-- dramaticer:section:([a-z_]+) -->$/gm
			: new RegExp(
					`^<!-- dramaticer:section:${escapeRegExp(token)}:([a-z_]+) -->$`,
					"gm",
				);
	const matches: {
		readonly key: string;
		readonly start: number;
		readonly end: number;
	}[] = [];
	for (const match of body.matchAll(markerRe)) {
		const key = match[1];
		if (key === undefined || match.index === undefined) continue;
		matches.push({
			key,
			start: match.index,
			end: match.index + match[0].length,
		});
	}
	if (matches.length === 0) return null;
	const sections = new Map<string, string>();
	for (let i = 0; i < matches.length; i += 1) {
		const cur = matches[i];
		if (cur === undefined) continue;
		const nextStart = matches[i + 1]?.start ?? body.length;
		let slice = body.slice(cur.end, nextStart);
		if (slice.startsWith("\n")) slice = slice.slice(1);
		// Skip the human-readable `## <Heading>` line and following blank separator.
		if (slice.startsWith("## ")) {
			const nl = slice.indexOf("\n");
			slice = nl === -1 ? "" : slice.slice(nl + 1);
			if (slice.startsWith("\n")) slice = slice.slice(1);
		}
		if (i + 1 < matches.length && slice.endsWith("\n\n")) {
			slice = slice.slice(0, -2);
		} else if (i + 1 < matches.length && slice.endsWith("\n")) {
			slice = slice.slice(0, -1);
		}
		sections.set(cur.key, slice);
	}
	return sections;
}

function parseMarkdownSections(body: string): Map<string, string> {
	const sections = new Map<string, string>();
	const lines = body.split("\n");
	let currentHeading: string | null = null;
	let buffer: string[] = [];
	let activeFence: { readonly char: string; readonly len: number } | null =
		null;
	const flush = () => {
		if (currentHeading !== null) {
			sections.set(currentHeading, buffer.join("\n").trim());
		}
	};
	for (const line of lines) {
		const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (fenceMatch !== null) {
			const fenceToken = fenceMatch[1] ?? "";
			const ch = fenceToken[0] ?? "`";
			if (activeFence === null) {
				activeFence = { char: ch, len: fenceToken.length };
			} else if (
				activeFence.char === ch &&
				fenceToken.length >= activeFence.len &&
				line.trim().length === fenceToken.length
			) {
				activeFence = null;
			}
		}
		if (activeFence === null && line.startsWith("## ")) {
			const heading = line.slice(3).trim();
			if (KNOWN_ENTITY_SECTION_HEADINGS.has(heading)) {
				flush();
				currentHeading = heading;
				buffer = [];
				continue;
			}
		}
		buffer.push(line);
	}
	flush();
	return sections;
}

export function groupByKey(
	rows: readonly RawSqlRow[],
	key: string,
): Map<string, RawSqlRow[]> {
	const map = new Map<string, RawSqlRow[]>();
	for (const row of rows) {
		const id = row[key];
		if (typeof id !== "string" || id.length === 0) continue;
		const list = map.get(id);
		if (list === undefined) map.set(id, [row]);
		else list.push(row);
	}
	return map;
}

export function oneByKey(
	rows: readonly RawSqlRow[],
	key: string,
): Map<string, RawSqlRow> {
	const map = new Map<string, RawSqlRow>();
	for (const row of rows) {
		const id = row[key];
		if (typeof id === "string" && id.length > 0) {
			map.set(id, row);
		}
	}
	return map;
}

export function serializeEntityMarkdown(input: {
	readonly entity: RawSqlRow;
	readonly aliases: readonly string[];
	readonly profile: RawSqlRow | null;
	readonly frontmatterExtras?: Readonly<Record<string, unknown>>;
}): string {
	const { entity, aliases, profile, frontmatterExtras } = input;
	let secrets: unknown[] = [];
	let habits: unknown[] = [];
	if (profile !== null) {
		try {
			const parsedSecrets: unknown = JSON.parse(
				String(profile.secrets_json ?? "[]"),
			);
			if (Array.isArray(parsedSecrets)) secrets = parsedSecrets;
		} catch {
			secrets = [];
		}
		try {
			const parsedHabits: unknown = JSON.parse(
				String(profile.habits_json ?? "[]"),
			);
			if (Array.isArray(parsedHabits)) habits = parsedHabits;
		} catch {
			habits = [];
		}
	}
	const descriptionText =
		typeof entity.description === "string" ? entity.description : "";
	const summaryText =
		profile !== null
			? typeof profile.summary === "string"
				? profile.summary
				: ""
			: descriptionText;
	const publicText =
		profile !== null
			? typeof profile.public_profile === "string"
				? profile.public_profile
				: ""
			: descriptionText;
	const deepText =
		typeof profile?.deep_profile === "string" ? profile.deep_profile : "";
	const combinedText = `${summaryText}\n${publicText}\n${deepText}`;
	let sectionToken: string | null = null;
	if (combinedText.includes("<!-- dramaticer:section:")) {
		do {
			sectionToken = randomUUID().slice(0, 8);
		} while (combinedText.includes(`<!-- dramaticer:section:${sectionToken}:`));
	}
	const frontmatter: Record<string, unknown> = {
		id: entity.id,
		kind: entity.kind,
		name: entity.name,
		normalizedName: entity.normalized_name,
		description: descriptionText,
		aliases,
		source: entity.source,
		createdAt: entity.created_at,
		roleInStory: profile?.role_in_story ?? null,
		profileUpdatedAt: profile?.updated_at ?? null,
		...(frontmatterExtras ?? {}),
		...(sectionToken === null ? {} : { sectionToken }),
	};
	const body = [
		`${makeSectionMarker(sectionToken, "summary")}\n## 简介\n\n${summaryText}`,
		`${makeSectionMarker(sectionToken, "public_profile")}\n## 公开档案\n\n${publicText}`,
		`${makeSectionMarker(sectionToken, "deep_profile")}\n## 深度档案\n\n${deepText}`,
		`${makeSectionMarker(sectionToken, "secrets")}\n## 秘密\n\n\`\`\`yaml\n${stringifyYaml(secrets).trimEnd()}\n\`\`\``,
		`${makeSectionMarker(sectionToken, "habits")}\n## 习惯\n\n\`\`\`yaml\n${stringifyYaml(habits).trimEnd()}\n\`\`\``,
	].join("\n\n");
	return formatFrontmatter(frontmatter, body);
}

function extractYamlFence(sectionText: string): unknown {
	const match = /^```yaml\n([\s\S]*?)\n```$/m.exec(sectionText);
	if (match === null) return [];
	return parseYaml(match[1] ?? "[]");
}

export function deserializeEntityMarkdown(text: string): {
	readonly entity: RawSqlRow;
	readonly aliases: readonly string[];
	readonly profile: RawSqlRow | null;
	readonly visualProfile: RawSqlRow | null;
} {
	const { data, body } = splitFrontmatter(text);
	const sectionToken =
		typeof data.sectionToken === "string" ? data.sectionToken : null;
	const marked = parseMarkedEntitySections(body, sectionToken);
	const sections = marked ?? parseMarkdownSections(body);
	const id = String(data.id ?? randomUUID());
	const kind = String(data.kind ?? "character");
	const name = String(data.name ?? "未命名");
	const normalizedName = String(data.normalizedName ?? name);
	const source = String(data.source ?? "manual");
	const createdAt = String(data.createdAt ?? new Date().toISOString());
	const summary =
		marked !== null
			? (sections.get("summary") ?? "")
			: (sections.get("简介") ?? "");
	const publicProfile =
		marked !== null
			? (sections.get("公开档案") ?? sections.get("public_profile") ?? "")
			: (sections.get("公开档案") ?? "");
	const deepProfile =
		marked !== null
			? (sections.get("deep_profile") ?? "")
			: (sections.get("深度档案") ?? "");
	const secretsSection =
		marked !== null
			? (sections.get("secrets") ?? "")
			: (sections.get("秘密") ?? "");
	const habitsSection =
		marked !== null
			? (sections.get("habits") ?? "")
			: (sections.get("习惯") ?? "");
	const aliases = Array.isArray(data.aliases)
		? data.aliases.filter((v): v is string => typeof v === "string")
		: [];
	const roleInStory =
		typeof data.roleInStory === "string" ? data.roleInStory : null;
	const profile: RawSqlRow | null =
		roleInStory === null
			? null
			: {
					entity_id: id,
					story_id: "",
					role_in_story: roleInStory,
					summary,
					public_profile: publicProfile,
					deep_profile: deepProfile,
					secrets_json: JSON.stringify(extractYamlFence(secretsSection) ?? []),
					habits_json: JSON.stringify(extractYamlFence(habitsSection) ?? []),
					updated_at:
						typeof data.profileUpdatedAt === "string"
							? data.profileUpdatedAt
							: createdAt,
				};
	const visualProfile =
		typeof data.visualProfile === "object" &&
		data.visualProfile !== null &&
		!Array.isArray(data.visualProfile)
			? (data.visualProfile as RawSqlRow)
			: null;
	const description =
		typeof data.description === "string"
			? data.description
			: publicProfile || summary;
	return {
		entity: {
			id,
			story_id: "",
			kind,
			name,
			normalized_name: normalizedName,
			description,
			source,
			created_at: createdAt,
		},
		aliases,
		profile,
		visualProfile,
	};
}
