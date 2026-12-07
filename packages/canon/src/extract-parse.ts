import type { CanonEntityInput } from "./repo-mappers.js";
import {
	type CanonChapterRecord,
	type CanonChunkExtraction,
	type CanonChunkPlan,
	type CanonChunkProgress,
	type CanonEntityKind,
	type CanonEntityRecord,
	type CanonExtractedEvent,
	type CanonExtractedFact,
	type CanonExtractedVoice,
	isCanonEntityKind,
} from "./types.js";

/** 校验时需要的上下文：本块范围、原文与当前名册。 */
export interface CanonChunkValidationContext {
	readonly chunk: CanonChunkPlan;
	readonly paragraphs: readonly string[];
	readonly roster: readonly CanonEntityRecord[];
}

/** 从模型回复里取出 JSON；允许 ```json 围栏与前后少量说明。 */
export function parseCanonExtractionResponse(
	text: string,
): CanonChunkExtraction {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) {
		throw new Error("模型回复里没有 JSON 对象");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch (error) {
		throw new Error(
			`模型回复的 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("模型回复的 JSON 不是对象");
	}
	const record = parsed as Record<string, unknown>;
	return {
		events: readArray(record.events, "events").map(readEvent),
		voices: readArray(record.voices, "voices").map(readVoice),
		facts: readArray(record.facts, "facts").map(readFact),
	};
}

/**
 * 块级程序校验与温和规范化：
 * - 段落范围必须严格落在当前块内；
 * - 参与人物校验合并既有 `roster` 与本块新抽出的 `facts` 别名（含传递闭包）；
 * - 若事件已有至少 1 个在原文核验通过的参与人物，对个别未逐字命中的多余/组合称呼人物裁剪并告警；
 * - 若事件填写了参与人物但无一在原文命中，仍拒收该块。
 */
export function validateCanonChunkExtraction(
	extraction: CanonChunkExtraction,
	context: CanonChunkValidationContext,
): CanonChunkExtraction {
	const chunkText = context.paragraphs
		.slice(context.chunk.startParagraph - 1, context.chunk.endParagraph)
		.join("\n");
	const aliasGroups: readonly (readonly string[])[] = [
		...context.roster.map((entity) => [entity.name, ...entity.aliases]),
		...extraction.facts.map((fact) => [fact.name, ...fact.aliases]),
	];
	const aliasesFor = (name: string): readonly string[] => {
		const candidates = new Set<string>([name]);
		let grew = true;
		while (grew) {
			grew = false;
			for (const group of aliasGroups) {
				if (!group.some((item) => candidates.has(item))) continue;
				for (const item of group) {
					if (!candidates.has(item)) {
						candidates.add(item);
						grew = true;
					}
				}
			}
		}
		return [...candidates];
	};
	const normalizedEvents: CanonExtractedEvent[] = [];
	let trimmedAny = false;
	for (const event of extraction.events) {
		if (
			!Number.isInteger(event.paragraphStart) ||
			!Number.isInteger(event.paragraphEnd) ||
			event.paragraphStart < context.chunk.startParagraph ||
			event.paragraphEnd > context.chunk.endParagraph ||
			event.paragraphStart > event.paragraphEnd
		) {
			throw new Error(
				`事件「${event.title}」的段落范围 ${event.paragraphStart}-${event.paragraphEnd} 超出本块 ${context.chunk.startParagraph}-${context.chunk.endParagraph}`,
			);
		}
		if (event.participants.length === 0) {
			normalizedEvents.push(event);
			continue;
		}
		const grounded: string[] = [];
		const ungrounded: string[] = [];
		for (const participant of event.participants) {
			if (aliasesFor(participant).some((name) => chunkText.includes(name))) {
				grounded.push(participant);
			} else {
				ungrounded.push(participant);
			}
		}
		if (grounded.length === 0) {
			throw new Error(
				`事件「${event.title}」的参与人物「${ungrounded[0]}」没有在本块原文出现`,
			);
		}
		if (ungrounded.length > 0) {
			trimmedAny = true;
			console.warn(
				`[canon] 本块事件「${event.title}」裁剪未在原文逐字命中的参与人物：${ungrounded.join("、")}`,
			);
			normalizedEvents.push({ ...event, participants: grounded });
		} else {
			normalizedEvents.push(event);
		}
	}
	return trimmedAny ? { ...extraction, events: normalizedEvents } : extraction;
}

export function chunkPlanMatches(
	chunks: readonly CanonChunkProgress[] | readonly CanonChunkPlan[],
	chapter: CanonChapterRecord,
): boolean {
	if (chunks.length === 0) return false;
	let nextStart = 1;
	for (const chunk of chunks) {
		if (
			chunk.startParagraph !== nextStart ||
			chunk.endParagraph < chunk.startParagraph ||
			chunk.endParagraph > chapter.paragraphs.length
		) {
			return false;
		}
		nextStart = chunk.endParagraph + 1;
	}
	return nextStart === chapter.paragraphs.length + 1;
}

/** 把事实里的别名归到标准名；事件参与人物与话术人物一起归并。 */
export function canonicalizeExtraction(
	extraction: CanonChunkExtraction,
	roster: readonly CanonEntityRecord[],
	chapterOrdinal: number,
): {
	readonly events: readonly CanonExtractedEvent[];
	readonly voices: readonly CanonExtractedVoice[];
	readonly facts: readonly CanonExtractedFact[];
	readonly entities: readonly CanonEntityInput[];
} {
	const known = new Map<
		string,
		{
			name: string;
			aliases: string[];
			kind: CanonEntityKind;
			chapterOrdinal: number;
		}
	>();
	for (const entity of roster) {
		known.set(entity.name, {
			name: entity.name,
			aliases: [...entity.aliases],
			kind: entity.kind,
			chapterOrdinal: entity.firstChapterOrdinal,
		});
	}
	const resolve = (name: string): string => {
		for (const entity of known.values()) {
			if (entity.name === name || entity.aliases.includes(name)) {
				return entity.name;
			}
		}
		return name;
	};
	const facts: CanonExtractedFact[] = [];
	const appeared = new Set<string>();
	for (const fact of extraction.facts) {
		const name = resolve(fact.name);
		appeared.add(name);
		const aliases = [...new Set(fact.aliases.map(resolve))].filter(
			(alias) => alias !== name,
		);
		const existing = known.get(name);
		if (existing === undefined) {
			known.set(name, {
				name,
				aliases,
				kind: fact.kind,
				chapterOrdinal,
			});
		} else {
			for (const alias of aliases) {
				if (!existing.aliases.includes(alias)) existing.aliases.push(alias);
			}
			existing.kind = fact.kind;
			existing.chapterOrdinal = Math.min(
				existing.chapterOrdinal,
				chapterOrdinal,
			);
		}
		facts.push({ ...fact, name, aliases });
	}
	const events = extraction.events.map((event) => ({
		...event,
		participants: [
			...new Set(event.participants.map((participant) => resolve(participant))),
		],
	}));
	const voices = extraction.voices.map((voice) => ({
		...voice,
		character: resolve(voice.character),
	}));
	for (const event of events) {
		for (const participant of event.participants) {
			appeared.add(participant);
			if (!known.has(participant)) {
				known.set(participant, {
					name: participant,
					aliases: [],
					kind: "人物",
					chapterOrdinal,
				});
			}
		}
	}
	for (const voice of voices) appeared.add(voice.character);
	return {
		events,
		voices,
		facts,
		// 只有这一章真正出现的实体才把末章推到这一章；名册里其余实体保持原范围。
		entities: [...known.values()].map((entity) => ({
			...entity,
			chapterOrdinal: appeared.has(entity.name)
				? chapterOrdinal
				: entity.chapterOrdinal,
		})),
	};
}

function readArray(value: unknown, label: string): readonly unknown[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} 必须是数组`);
	return value;
}

function readText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function readOptionalText(value: unknown, label: string): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string")
		throw new Error(`${label} 必须是字符串或 null`);
	return value.trim() || null;
}

function readStringList(value: unknown, label: string): readonly string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`${label} 必须是字符串数组`);
	return value.map((item, index) =>
		readText(item, `${label} 第 ${index + 1} 项`),
	);
}

function readEvent(value: unknown): CanonExtractedEvent {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("事件必须是对象");
	}
	const record = value as Record<string, unknown>;
	if (typeof record.isInterlude !== "boolean") {
		throw new Error("事件的 isInterlude 必须是布尔值");
	}
	if (
		typeof record.paragraphStart !== "number" ||
		typeof record.paragraphEnd !== "number"
	) {
		throw new Error("事件的段落范围必须是数字");
	}
	return {
		title: readText(record.title, "事件标题"),
		summary: readText(record.summary, "事件概要"),
		digest: readText(record.digest, "事件缩写"),
		participants: readStringList(record.participants, "事件参与人物"),
		location: readOptionalText(record.location, "事件地点"),
		timeText: readOptionalText(record.time, "事件时间"),
		paragraphStart: record.paragraphStart,
		paragraphEnd: record.paragraphEnd,
		isInterlude: record.isInterlude,
	};
}

function readVoice(value: unknown): CanonExtractedVoice {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("话术必须是对象");
	}
	const record = value as Record<string, unknown>;
	if (record.kind !== "speech" && record.kind !== "thought") {
		throw new Error("话术的 kind 只能是 speech 或 thought");
	}
	return {
		character: readText(record.character, "话术人物"),
		kind: record.kind,
		text: readText(record.text, "话术原文"),
	};
}

function readFact(value: unknown): CanonExtractedFact {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("实体增量必须是对象");
	}
	const record = value as Record<string, unknown>;
	const kind = record.kind;
	if (!isCanonEntityKind(kind)) {
		throw new Error("实体类别必须是 人物、地点、势力、物品 或 其他");
	}
	return {
		name: readText(record.name, "实体名"),
		aliases: readStringList(record.aliases, "实体别名"),
		kind,
		fact: readText(record.fact, "实体事实"),
	};
}
