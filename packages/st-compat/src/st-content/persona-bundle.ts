import {
	type JsonObject,
	type ParsedPersonaBundle,
	type ParsedPersonaBundleEntry,
	type PersonaContentCodec,
	type PersonaExportItem,
	isJsonObject,
} from "@dramaticer/core";

/** 批量导入时从 ST `personas.json` 或平铺数组解析出的单条人设（含 ST 位置/深度元数据）。 */
export interface StPersonaBundleEntry extends ParsedPersonaBundleEntry {
	readonly avatar: string | null;
	readonly position: number;
	readonly depth: number;
	readonly role: number;
	readonly lorebook: string | null;
}

export interface ParsedStPersonaBundle extends ParsedPersonaBundle {
	readonly entries: readonly StPersonaBundleEntry[];
	readonly defaultAvatar: string | null;
}

function stripAvatarExtension(key: string): string {
	return key
		.trim()
		.replace(/\.(png|jpe?g|webp|gif|bmp)$/i, "")
		.replace(/^\d{10,}-/, "")
		.trim();
}

function readLooseInt(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isFinite(value)) {
		const n = Math.trunc(value);
		return n >= 0 ? n : fallback;
	}
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		return Number(value.trim());
	}
	return fallback;
}

function readTrimmed(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const s = value.trim();
	return s.length > 0 ? s : null;
}

function normalizeDefaultPointer(value: unknown): string | null {
	const s = readTrimmed(value);
	return s === null || s === "undefined" || s === "none" ? null : s;
}

function parseFlatPersonaArray(
	items: readonly unknown[],
	defaultPointer: string | null,
): { readonly entries: StPersonaBundleEntry[]; readonly skipped: number } {
	const entries: StPersonaBundleEntry[] = [];
	let skipped = 0;
	for (const raw of items) {
		if (!isJsonObject(raw)) {
			skipped += 1;
			continue;
		}
		const avatar = readTrimmed(raw.avatar);
		const name =
			readTrimmed(raw.name) ??
			(avatar !== null ? readTrimmed(stripAvatarExtension(avatar)) : null);
		const description =
			readTrimmed(raw.description) ??
			readTrimmed(raw.content) ??
			readTrimmed(raw.prompt);
		if (name === null || description === null) {
			skipped += 1;
			continue;
		}
		const defaultRoleSlot =
			readTrimmed(raw.defaultRoleSlot) ??
			readTrimmed(raw.roleSlot) ??
			readTrimmed(raw.title);
		const isDefault =
			raw.isDefault === true ||
			raw.default === true ||
			raw.is_default === true ||
			(defaultPointer !== null &&
				(defaultPointer === avatar || defaultPointer === name));
		entries.push({
			avatar,
			name,
			description,
			isDefault,
			defaultRoleSlot,
			position: readLooseInt(raw.position, 0),
			depth: readLooseInt(raw.depth, 2),
			role: readLooseInt(raw.role, 0),
			lorebook: readTrimmed(raw.lorebook),
		});
	}
	return { entries, skipped };
}

function deduplicatePersonaEntries(
	rawEntries: readonly StPersonaBundleEntry[],
): { readonly entries: StPersonaBundleEntry[]; readonly extraSkipped: number } {
	const deduped: StPersonaBundleEntry[] = [];
	const indexByKey = new Map<string, number>();
	let extraSkipped = 0;
	for (const entry of rawEntries) {
		const key = `${entry.name}\u0000${entry.description}`;
		const prevIdx = indexByKey.get(key);
		if (prevIdx !== undefined) {
			extraSkipped += 1;
			const prev = deduped[prevIdx];
			if (prev !== undefined && !prev.isDefault && entry.isDefault) {
				deduped[prevIdx] = { ...prev, isDefault: true };
			}
			continue;
		}
		indexByKey.set(key, deduped.length);
		deduped.push(entry);
	}
	return { entries: deduped, extraSkipped };
}

/**
 * 解析 SillyTavern `personas.json`（兼容标准 `personas` + `persona_descriptions` + `default_persona`、
 * `power_user` 包裹的 `settings.json` 以及平铺数组格式），并自动合并文件内完全重复的条目。
 */
export function parseStPersonasJson(rawJson: string): ParsedStPersonaBundle {
	if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
		throw new Error("人设 JSON 内容不能为空");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		throw new Error("人设文件不是合法的 JSON");
	}
	if (Array.isArray(parsed)) {
		const flat = parseFlatPersonaArray(parsed, null);
		const { entries, extraSkipped } = deduplicatePersonaEntries(flat.entries);
		return {
			entries,
			skipped: flat.skipped + extraSkipped,
			defaultAvatar: entries.find((item) => item.isDefault)?.avatar ?? null,
		};
	}
	if (!isJsonObject(parsed)) {
		throw new Error("人设文件顶层必须是 JSON 对象或数组");
	}
	const container = isJsonObject(parsed.power_user)
		? parsed.power_user
		: parsed;
	const defaultPointer =
		normalizeDefaultPointer(container.default_persona) ??
		normalizeDefaultPointer(parsed.default_persona) ??
		normalizeDefaultPointer(parsed.user_avatar);
	if (Array.isArray(container.personas)) {
		const flat = parseFlatPersonaArray(container.personas, defaultPointer);
		const { entries, extraSkipped } = deduplicatePersonaEntries(flat.entries);
		return {
			entries,
			skipped: flat.skipped + extraSkipped,
			defaultAvatar: defaultPointer,
		};
	}
	const namesObj: JsonObject = isJsonObject(container.personas)
		? container.personas
		: {};
	const descMapObj: JsonObject = isJsonObject(container.persona_descriptions)
		? container.persona_descriptions
		: {};
	if (
		!isJsonObject(container.personas) &&
		!isJsonObject(container.persona_descriptions)
	) {
		throw new Error("未在 JSON 中找到 personas 或 persona_descriptions 字段");
	}
	const keys = new Set<string>([
		...Object.keys(namesObj),
		...Object.keys(descMapObj),
	]);
	const rawEntries: StPersonaBundleEntry[] = [];
	let skipped = 0;
	for (const key of keys) {
		const name =
			readTrimmed(namesObj[key]) ??
			readTrimmed(stripAvatarExtension(key)) ??
			null;
		const descRaw = descMapObj[key];
		const descObj = isJsonObject(descRaw) ? descRaw : null;
		const description =
			typeof descRaw === "string"
				? readTrimmed(descRaw)
				: descObj !== null
					? readTrimmed(descObj.description)
					: null;
		if (name === null || description === null) {
			skipped += 1;
			continue;
		}
		rawEntries.push({
			avatar: key,
			name,
			description,
			isDefault:
				defaultPointer !== null &&
				(defaultPointer === key || defaultPointer === name),
			defaultRoleSlot: descObj !== null ? readTrimmed(descObj.title) : null,
			position: descObj !== null ? readLooseInt(descObj.position, 0) : 0,
			depth: descObj !== null ? readLooseInt(descObj.depth, 2) : 2,
			role: descObj !== null ? readLooseInt(descObj.role, 0) : 0,
			lorebook: descObj !== null ? readTrimmed(descObj.lorebook) : null,
		});
	}
	const { entries, extraSkipped } = deduplicatePersonaEntries(rawEntries);
	return {
		entries,
		skipped: skipped + extraSkipped,
		defaultAvatar: defaultPointer,
	};
}

function buildAvatarKey(
	name: string,
	index: number,
	used: Set<string>,
): string {
	const cleaned = name
		.trim()
		.replace(/[\\/:*?"<>|\s]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 48);
	const stem = cleaned.length > 0 ? cleaned : `persona_${index + 1}`;
	let candidate = `${stem}.png`;
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `${stem}_${suffix}.png`;
		suffix += 1;
	}
	used.add(candidate);
	return candidate;
}

/** 将全局人设列表导出为 SillyTavern 标准兼容 `personas.json` 文本。 */
export function exportStPersonasJson(
	items: readonly PersonaExportItem[],
): string {
	const personas: Record<string, string> = {};
	const personaDescriptions: Record<string, JsonObject> = {};
	const usedKeys = new Set<string>();
	let defaultPersona = "";
	items.forEach((item, index) => {
		const name = item.name.trim();
		const description = item.description.trim();
		if (name.length === 0 || description.length === 0) return;
		const key = buildAvatarKey(name, index, usedKeys);
		personas[key] = name;
		personaDescriptions[key] = {
			description,
			position: 0,
			depth: 2,
			role: 0,
			lorebook: "",
			title: item.defaultRoleSlot?.trim() ?? "",
		};
		if (item.isDefault === true && defaultPersona.length === 0) {
			defaultPersona = key;
		}
	});
	return JSON.stringify(
		{
			personas,
			persona_descriptions: personaDescriptions,
			default_persona: defaultPersona,
		},
		null,
		2,
	);
}

/** 构建 `HostExtensions.content.persona` 端口实现（严守 I1/I15）。 */
export function createStPersonaContentCodec(): PersonaContentCodec {
	return {
		parsePersonaBundle(rawJson: string): ParsedPersonaBundle {
			const parsed = parseStPersonasJson(rawJson);
			return {
				entries: parsed.entries.map((item) => ({
					name: item.name,
					description: item.description,
					isDefault: item.isDefault === true,
					defaultRoleSlot: item.defaultRoleSlot ?? null,
				})),
				skipped: parsed.skipped,
			};
		},
		exportPersonaBundle: (entries) => exportStPersonasJson(entries),
	};
}
