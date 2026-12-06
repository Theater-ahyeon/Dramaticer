import type { MemoryEvent, PlotNote } from "../domain/memory.js";
import {
	CODEX_ROLE_LABELS,
	type EntityProfile,
	type EntityRelation,
	OPEN_THREAD_STATUS_LABELS,
	type OpenThread,
} from "../domain/world-codex.js";
import type { Entity, EntityKind } from "../entity.js";
import type { LedgerClue, LedgerRelation } from "../ledger/read.js";
import type { MemorySecret } from "../memory/epistemic.js";
import type { NotebookPage } from "../memory/notebook.js";
import type { WikiPage } from "../memory/view-wiki.js";

/** Obsidian 友好 Markdown 百科 ZIP 导出的纯领域输入（无 I/O、无绝对路径 I2）。 */
export interface ObsidianWikiExportInput {
	readonly storyId: string;
	readonly storyTitle: string;
	readonly exportedAt?: string;
	readonly entities: readonly Entity[];
	readonly entityProfiles: readonly EntityProfile[];
	readonly wikiPages: readonly WikiPage[];
	readonly notebookPages: readonly NotebookPage[];
	readonly codexRelations: readonly EntityRelation[];
	readonly ledgerRelations: readonly LedgerRelation[];
	readonly events: readonly MemoryEvent[];
	readonly eventQuotes: ReadonlyMap<string, string>;
	readonly floorOfNode: ReadonlyMap<string, number>;
	readonly openClues: readonly LedgerClue[];
	readonly openThreads: readonly OpenThread[];
	readonly plotNotes: readonly PlotNote[];
	readonly secrets: readonly MemorySecret[];
}

export interface LinkTarget {
	readonly entityId: string;
	readonly noteStem: string;
	readonly matchText: string;
}

export interface ResolvedEntityNote {
	readonly entity: Entity;
	readonly folder: string;
	readonly noteStem: string;
	readonly archivePath: string;
	readonly profile: EntityProfile | undefined;
	readonly wiki: WikiPage | undefined;
	readonly notebook: NotebookPage | undefined;
}

export interface UnifiedRelation {
	readonly sourceLabel: string;
	readonly targetLabel: string;
	readonly sourceEntityId: string | null;
	readonly targetEntityId: string | null;
	readonly relationType: string;
	readonly detail: string;
	readonly floorNo: number | null;
}

export const ENTITY_KIND_FOLDERS: Readonly<Record<EntityKind, string>> = {
	character: "人物",
	location: "地点",
	faction: "势力",
	item: "物品",
	lore: "设定",
	unknown: "设定",
};

export const ENTITY_KIND_ORDER: readonly EntityKind[] = [
	"character",
	"location",
	"faction",
	"item",
	"lore",
	"unknown",
];

const ORIGIN_LABELS: Readonly<Record<string, string>> = {
	settler: "后台结算",
	model: "正文记录",
	player: "手动修改",
	events: "事件提取",
	npc_agenda: "角色暗线",
	reflection: "章末总结",
	import: "导入",
	card: "设定卡",
	director: "剧情推进",
};

export function formatYamlFrontmatter(
	fields: ReadonlyArray<readonly [string, string | number | readonly string[]]>,
): string {
	const lines: string[] = ["---"];
	for (const [key, value] of fields) {
		if (typeof value === "number") {
			lines.push(`${key}: ${value}`);
		} else if (typeof value === "string") {
			lines.push(`${key}: ${JSON.stringify(value)}`);
		} else if (value.length === 0) {
			lines.push(`${key}: []`);
		} else {
			lines.push(`${key}:`);
			for (const item of value) {
				lines.push(`  - ${JSON.stringify(item)}`);
			}
		}
	}
	lines.push("---");
	return lines.join("\n");
}

export function buildLinkTargets(
	notes: readonly ResolvedEntityNote[],
): LinkTarget[] {
	const targets: LinkTarget[] = [];
	const seen = new Set<string>();
	for (const note of notes) {
		for (const raw of [note.entity.name, ...note.entity.aliases]) {
			const text = raw.trim();
			if (text.length < 2) continue;
			const key = text.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			targets.push({
				entityId: note.entity.id,
				noteStem: note.noteStem,
				matchText: text,
			});
		}
	}
	return targets.sort((a, b) => b.matchText.length - a.matchText.length);
}

/** 将正文中出现的其他实体名转换为 Obsidian `[[双向链接]]`，跳过已有双链与行内代码。 */
export function wikilinkText(
	text: string,
	targets: readonly LinkTarget[],
	selfEntityId: string | null,
): string {
	if (text.length === 0 || targets.length === 0) return text;
	const active =
		selfEntityId === null
			? targets
			: targets.filter((item) => item.entityId !== selfEntityId);
	if (active.length === 0) return text;

	return text
		.split(/(\[\[[^\]]+\]\]|`[^`]+`)/g)
		.map((part, index) =>
			index % 2 === 1 || part.length === 0
				? part
				: linkifyPlainSegment(part, active),
		)
		.join("");
}

function linkifyPlainSegment(
	segment: string,
	targets: readonly LinkTarget[],
): string {
	let out = "";
	let rest = segment;
	let guard = 0;
	while (rest.length > 0 && guard < 200) {
		guard += 1;
		let bestIndex = -1;
		let bestTarget: LinkTarget | null = null;
		for (const target of targets) {
			const idx = rest.indexOf(target.matchText);
			if (idx < 0) continue;
			if (
				bestIndex < 0 ||
				idx < bestIndex ||
				(idx === bestIndex &&
					bestTarget !== null &&
					target.matchText.length > bestTarget.matchText.length)
			) {
				bestIndex = idx;
				bestTarget = target;
			}
		}
		if (bestTarget === null || bestIndex < 0) break;
		if (bestIndex > 0) out += rest.slice(0, bestIndex);
		out +=
			bestTarget.noteStem === bestTarget.matchText
				? `[[${bestTarget.noteStem}]]`
				: `[[${bestTarget.noteStem}|${bestTarget.matchText}]]`;
		rest = rest.slice(bestIndex + bestTarget.matchText.length);
	}
	return out + rest;
}

function formatNoteLink(note: ResolvedEntityNote): string {
	return note.noteStem === note.entity.name
		? `[[${note.noteStem}]]`
		: `[[${note.noteStem}|${note.entity.name}]]`;
}

export function formatNameLink(
	nameOrId: string,
	noteById: ReadonlyMap<string, ResolvedEntityNote>,
	noteByName: ReadonlyMap<string, ResolvedEntityNote>,
): string {
	const direct =
		noteById.get(nameOrId) ?? noteByName.get(nameOrId.trim().toLowerCase());
	return direct === undefined ? nameOrId : formatNoteLink(direct);
}

function commonDocFrontmatter(
	title: string,
	type: string,
	tag: string,
	storyTitle: string,
	storyId: string,
	exportedIso: string,
): string {
	return formatYamlFrontmatter([
		["title", title],
		["type", type],
		["tags", ["dramaticer", tag]],
		["story", storyTitle],
		["story_id", storyId],
		["exported_at", exportedIso],
	]);
}

function formatFloorRange(from: number | null, to: number | null): string {
	if (from === null && to === null) return "";
	if (from === to || to === null) return `[F${from}]`;
	if (from === null) return `[F${to}]`;
	return `[F${from}–F${to}]`;
}

function formatStatementBadges(
	statement: WikiPage["sections"][number]["statements"][number],
): string {
	const tags: string[] = [];
	if (statement.old && statement.validUntilFloor !== null) {
		tags.push(`至第 ${statement.validUntilFloor} 楼`);
	} else if (statement.floorNo !== null) {
		tags.push(`第 ${statement.floorNo} 楼`);
	}
	if (statement.source === "player") {
		tags.push("手动修改");
	} else if (statement.origin) {
		tags.push(ORIGIN_LABELS[statement.origin] ?? statement.origin);
	}
	if (statement.epistemic === "restricted") tags.push("局部知情");
	else if (statement.epistemic === "public") tags.push("公开事实");
	if (
		typeof statement.confidence === "number" &&
		Number.isFinite(statement.confidence)
	) {
		tags.push(`置信 ${Math.round(statement.confidence * 100)}%`);
	}
	if (statement.locked) tags.push("已锁定");
	return tags.length > 0 ? `（${tags.join(" · ")}）` : "";
}

export function unifyRelations(
	input: ObsidianWikiExportInput,
	noteById: ReadonlyMap<string, ResolvedEntityNote>,
	noteByName: ReadonlyMap<string, ResolvedEntityNote>,
): UnifiedRelation[] {
	const out: UnifiedRelation[] = [];
	const seen = new Set<string>();
	for (const rel of input.codexRelations) {
		const key = `${rel.sourceEntityId}|${rel.targetEntityId}|${rel.relationType}`;
		seen.add(key);
		out.push({
			sourceLabel: formatNameLink(rel.sourceEntityId, noteById, noteByName),
			targetLabel: formatNameLink(rel.targetEntityId, noteById, noteByName),
			sourceEntityId: rel.sourceEntityId,
			targetEntityId: rel.targetEntityId,
			relationType: rel.relationType,
			detail: rel.note.trim(),
			floorNo:
				rel.anchorNodeId === null
					? null
					: (input.floorOfNode.get(rel.anchorNodeId) ?? null),
		});
	}
	for (const rel of input.ledgerRelations) {
		const srcNote = noteByName.get(rel.from.trim().toLowerCase());
		const dstNote = noteByName.get(rel.to.trim().toLowerCase());
		const relationType = rel.type ?? "关系";
		const key = `${srcNote?.entity.id ?? rel.from}|${dstNote?.entity.id ?? rel.to}|${relationType}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const notes: string[] = [];
		if (rel.stage) notes.push(`阶段：${rel.stage}`);
		if (rel.affectionOuter) notes.push(`表层态度：${rel.affectionOuter}`);
		if (rel.affectionInner) notes.push(`内心态度：${rel.affectionInner}`);
		if (rel.turningPoint) notes.push(`转折：${rel.turningPoint}`);
		out.push({
			sourceLabel: formatNameLink(rel.from, noteById, noteByName),
			targetLabel: formatNameLink(rel.to, noteById, noteByName),
			sourceEntityId: srcNote?.entity.id ?? null,
			targetEntityId: dstNote?.entity.id ?? null,
			relationType,
			detail: notes.join("；"),
			floorNo: null,
		});
	}
	return out;
}

export function renderEntityNoteMarkdown(
	note: ResolvedEntityNote,
	relations: readonly UnifiedRelation[],
	targets: readonly LinkTarget[],
	storyId: string,
	exportedIso: string,
): string {
	const aliases = note.entity.aliases.filter(
		(alias) =>
			alias.trim().length > 0 &&
			alias.trim().toLowerCase() !== note.entity.name.trim().toLowerCase(),
	);
	const frontmatterFields: Array<
		readonly [string, string | number | readonly string[]]
	> = [
		["title", note.entity.name],
		["type", note.entity.kind],
		["category", note.folder],
		["aliases", aliases],
		["tags", ["dramaticer", note.folder]],
		["story_id", storyId],
		["exported_at", exportedIso],
	];
	if (note.wiki !== undefined && note.wiki.uptoFloor > 0) {
		frontmatterFields.push(["upto_floor", note.wiki.uptoFloor]);
	}
	if (note.entity.source.trim().length > 0) {
		frontmatterFields.push(["source", note.entity.source.trim()]);
	}
	if (note.profile !== undefined) {
		frontmatterFields.push([
			"role_in_story",
			CODEX_ROLE_LABELS[note.profile.roleInStory] ?? note.profile.roleInStory,
		]);
	}

	const sections: string[] = [
		formatYamlFrontmatter(frontmatterFields),
		`# ${note.entity.name}`,
	];
	const lead = (note.wiki?.lead ?? note.entity.description).trim();
	if (lead.length > 0) {
		sections.push(wikilinkText(lead, targets, note.entity.id));
	}

	if (note.profile !== undefined) {
		const parts: string[] = [];
		if (note.profile.summary.trim().length > 0) {
			parts.push(
				`- **概览**：${wikilinkText(note.profile.summary.trim(), targets, note.entity.id)}`,
			);
		}
		if (note.profile.publicProfile.trim().length > 0) {
			parts.push(
				`- **公开档案**：${wikilinkText(note.profile.publicProfile.trim(), targets, note.entity.id)}`,
			);
		}
		if (note.profile.deepProfile.trim().length > 0) {
			parts.push(
				`- **深层设定**：${wikilinkText(note.profile.deepProfile.trim(), targets, note.entity.id)}`,
			);
		}
		if (note.profile.habits.length > 0) {
			parts.push(`- **习惯特征**：${note.profile.habits.join("、")}`);
		}
		if (parts.length > 0) sections.push(`## 档案设定\n\n${parts.join("\n")}`);
	}

	if (note.notebook !== undefined) {
		const nbLines: string[] = [];
		if (note.notebook.now.trim().length > 0) {
			nbLines.push(
				`### 现在\n\n${wikilinkText(note.notebook.now.trim(), targets, note.entity.id)}`,
			);
		}
		if (
			note.notebook.base.trim().length > 0 &&
			note.notebook.base.trim() !== lead
		) {
			nbLines.push(
				`### 底色\n\n${wikilinkText(note.notebook.base.trim(), targets, note.entity.id)}`,
			);
		}
		if (note.notebook.past.length > 0) {
			const items = note.notebook.past.map((entry) => {
				const range = formatFloorRange(entry.fromFloor, entry.toFloor);
				const linked = wikilinkText(entry.text.trim(), targets, note.entity.id);
				return range.length > 0 ? `- ${range} ${linked}` : `- ${linked}`;
			});
			nbLines.push(`### 经历\n\n${items.join("\n")}`);
		}
		if (nbLines.length > 0) {
			sections.push(`## 故事记事\n\n${nbLines.join("\n\n")}`);
		}
	}

	for (const section of note.wiki?.sections ?? []) {
		if (section.statements.length === 0) continue;
		const lines: string[] = [];
		for (const st of section.statements) {
			const linked = wikilinkText(st.text.trim(), targets, note.entity.id);
			lines.push(`- ${linked}${formatStatementBadges(st)}`);
			if (st.quote !== null && st.quote.trim().length > 0) {
				lines.push(`  > ${st.quote.trim().replace(/\n+/g, "\n  > ")}`);
			}
		}
		sections.push(`## ${section.title}\n\n${lines.join("\n")}`);
	}

	const related = relations.filter(
		(rel) =>
			rel.sourceEntityId === note.entity.id ||
			rel.targetEntityId === note.entity.id,
	);
	if (related.length > 0) {
		const relLines = related.map((rel) => {
			const floorTag = rel.floorNo !== null ? `（第 ${rel.floorNo} 楼）` : "";
			const detail =
				rel.detail.length > 0
					? `：${wikilinkText(rel.detail, targets, note.entity.id)}`
					: "";
			return `- ${rel.sourceLabel} — **${rel.relationType}** → ${rel.targetLabel}${detail}${floorTag}`;
		});
		sections.push(`## 相关关系\n\n${relLines.join("\n")}`);
	}

	return `${sections.join("\n\n")}\n`;
}

export function renderRelationsMarkdown(
	storyTitle: string,
	storyId: string,
	exportedIso: string,
	relations: readonly UnifiedRelation[],
	targets: readonly LinkTarget[],
): string {
	const frontmatter = commonDocFrontmatter(
		"关系总览",
		"relations",
		"关系",
		storyTitle,
		storyId,
		exportedIso,
	);
	if (relations.length === 0) {
		return `${frontmatter}\n\n# 关系总览\n\n暂无已记录的人物或势力关系。\n`;
	}
	const rows = relations.map((rel) => {
		const detail =
			rel.detail.length > 0
				? wikilinkText(rel.detail, targets, null).replace(/\|/g, "\\|")
				: "—";
		const floor = rel.floorNo !== null ? `第 ${rel.floorNo} 楼` : "—";
		return `| ${rel.sourceLabel} | ${rel.relationType.replace(/\|/g, "\\|")} | ${rel.targetLabel} | ${detail} | ${floor} |`;
	});
	return `${frontmatter}\n\n# 关系总览\n\n| 主体 | 关系 | 对象 | 说明 | 锚点 |\n| --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`;
}

export function renderCluesMarkdown(
	input: ObsidianWikiExportInput,
	exportedIso: string,
	noteById: ReadonlyMap<string, ResolvedEntityNote>,
	noteByName: ReadonlyMap<string, ResolvedEntityNote>,
	targets: readonly LinkTarget[],
): string {
	const frontmatter = commonDocFrontmatter(
		"线索与伏笔",
		"clues",
		"线索",
		input.storyTitle,
		input.storyId,
		exportedIso,
	);
	const sections: string[] = [frontmatter, "# 线索与伏笔"];
	if (input.openClues.length > 0) {
		const lines = input.openClues.map((clue) => {
			const status = clue.status === "fulfilled" ? "已兑现" : "未兑现";
			return `- **${wikilinkText(clue.text ?? clue.id, targets, null)}**（${status}）`;
		});
		sections.push(`## 台账线索\n\n${lines.join("\n")}`);
	}
	if (input.openThreads.length > 0) {
		const lines = input.openThreads.map((thread) => {
			const statusLabel =
				OPEN_THREAD_STATUS_LABELS[thread.status] ?? thread.status;
			const entities = thread.entityIds
				.map((id) => formatNameLink(id, noteById, noteByName))
				.join("、");
			const location =
				thread.locationEntityId === null
					? ""
					: ` · 地点：${formatNameLink(thread.locationEntityId, noteById, noteByName)}`;
			const sourceFloor =
				thread.sourceNodeId === null
					? null
					: (input.floorOfNode.get(thread.sourceNodeId) ?? null);
			const floorTag = sourceFloor !== null ? ` · 第 ${sourceFloor} 楼` : "";
			const entityTag = entities.length > 0 ? ` · 关联：${entities}` : "";
			return `- **${wikilinkText(thread.title, targets, null)}**（${statusLabel}${entityTag}${location}${floorTag}）`;
		});
		sections.push(`## 开放因果线\n\n${lines.join("\n")}`);
	}
	if (input.plotNotes.length > 0) {
		const lines = input.plotNotes.map((note) => {
			const floor = input.floorOfNode.get(note.sourceNodeId) ?? null;
			const status = note.status === "fulfilled" ? "已兑现" : "未兑现";
			const floorTag = floor !== null ? ` · 第 ${floor} 楼` : "";
			return `- ${wikilinkText(note.text, targets, null)}（${status}${floorTag}）`;
		});
		sections.push(`## 剧情伏笔记录\n\n${lines.join("\n")}`);
	}
	if (sections.length === 2) sections.push("暂无已记录的线索或伏笔。");
	return `${sections.join("\n\n")}\n`;
}

export function renderEventsMarkdown(
	input: ObsidianWikiExportInput,
	exportedIso: string,
	noteById: ReadonlyMap<string, ResolvedEntityNote>,
	noteByName: ReadonlyMap<string, ResolvedEntityNote>,
	targets: readonly LinkTarget[],
): string {
	const frontmatter = commonDocFrontmatter(
		"事件时间线",
		"events",
		"事件",
		input.storyTitle,
		input.storyId,
		exportedIso,
	);
	if (input.events.length === 0) {
		return `${frontmatter}\n\n# 事件时间线\n\n暂无已提取的剧情事件。\n`;
	}
	const lines: string[] = [];
	for (const event of input.events) {
		const floor = input.floorOfNode.get(event.sourceNodeId) ?? null;
		const meta: string[] = [];
		if (floor !== null) meta.push(`第 ${floor} 楼`);
		if (event.storyTime) meta.push(event.storyTime);
		if (event.location) {
			meta.push(
				`地点：${formatNameLink(event.location, noteById, noteByName)}`,
			);
		}
		if (event.participants.length > 0) {
			meta.push(
				`参与：${event.participants.map((n) => formatNameLink(n, noteById, noteByName)).join("、")}`,
			);
		}
		if (event.knowers.length > 0) {
			meta.push(
				event.knowers.includes("*")
					? "公开事实"
					: `仅知情者：${event.knowers.map((n) => formatNameLink(n, noteById, noteByName)).join("、")}`,
			);
		}
		const origin = ORIGIN_LABELS[event.source] ?? event.source;
		if (origin.length > 0) meta.push(origin);
		const prefix = meta.length > 0 ? `**${meta.join(" · ")}** — ` : "";
		lines.push(`- ${prefix}${wikilinkText(event.text.trim(), targets, null)}`);
		const quote = input.eventQuotes.get(event.id);
		if (quote !== undefined && quote.trim().length > 0) {
			lines.push(`  > ${quote.trim().replace(/\n+/g, "\n  > ")}`);
		}
	}
	return `${frontmatter}\n\n# 事件时间线\n\n${lines.join("\n")}\n`;
}

export function renderSecretsMarkdown(
	input: ObsidianWikiExportInput,
	exportedIso: string,
	noteById: ReadonlyMap<string, ResolvedEntityNote>,
	noteByName: ReadonlyMap<string, ResolvedEntityNote>,
	targets: readonly LinkTarget[],
): string {
	const frontmatter = commonDocFrontmatter(
		"秘密与认知",
		"secrets",
		"秘密",
		input.storyTitle,
		input.storyId,
		exportedIso,
	);
	const lines = input.secrets.map((secret) => {
		const knowers =
			secret.knowers.length > 0
				? secret.knowers
						.map((name) => formatNameLink(name, noteById, noteByName))
						.join("、")
				: "暂无公开知情者";
		const beliefs = Object.entries(secret.mistakenBeliefs)
			.map(
				([actor, belief]) =>
					`${formatNameLink(actor, noteById, noteByName)}：${wikilinkText(belief, targets, null)}`,
			)
			.join("；");
		const parts = [
			`- **${wikilinkText(secret.text, targets, null)}**`,
			`  - 知情者：${knowers}`,
		];
		if (beliefs.length > 0) parts.push(`  - 局部认知：${beliefs}`);
		if (secret.unlockWhen) parts.push(`  - 揭露条件：${secret.unlockWhen}`);
		if (secret.floorNo !== null) {
			parts.push(`  - 来源：第 ${secret.floorNo} 楼`);
		}
		return parts.join("\n");
	});
	return `${frontmatter}\n\n# 秘密与认知\n\n${lines.join("\n")}\n`;
}

export function renderIndexMarkdown(
	input: ObsidianWikiExportInput,
	exportedIso: string,
	notes: readonly ResolvedEntityNote[],
	relationCount: number,
	clueCount: number,
): string {
	const frontmatter = formatYamlFrontmatter([
		["title", `${input.storyTitle} · 记忆百科`],
		["type", "index"],
		["tags", ["dramaticer", "wiki", "index"]],
		["story", input.storyTitle],
		["story_id", input.storyId],
		["exported_at", exportedIso],
		["entity_count", notes.length],
		["event_count", input.events.length],
		["relation_count", relationCount],
		["clue_count", clueCount],
	]);
	const sections: string[] = [
		frontmatter,
		`# ${input.storyTitle} · 记忆百科`,
		`本目录由 Dramaticer 导出，可直接作为 Obsidian 笔记库打开，支持 \`[[双向链接]]\` 与 YAML 属性检索。\n\n- 实体条目：${notes.length}\n- 关系条目：${relationCount}\n- 线索与伏笔：${clueCount}\n- 事件时间线：${input.events.length}`,
	];
	const grouped = new Map<string, ResolvedEntityNote[]>();
	for (const note of notes) {
		const list = grouped.get(note.folder) ?? [];
		list.push(note);
		grouped.set(note.folder, list);
	}
	for (const folder of ["人物", "地点", "势力", "物品", "设定"]) {
		const list = grouped.get(folder);
		if (list === undefined || list.length === 0) continue;
		const bullets = list.map((item) => {
			const floorNote =
				item.wiki !== undefined && item.wiki.uptoFloor > 0
					? `（写到第 ${item.wiki.uptoFloor} 楼）`
					: "";
			return `- ${formatNoteLink(item)}${floorNote}`;
		});
		sections.push(`## ${folder}\n\n${bullets.join("\n")}`);
	}
	const globalLinks = [
		"- [[关系总览]]",
		"- [[线索与伏笔]]",
		"- [[事件时间线]]",
		...(input.secrets.length > 0 ? ["- [[秘密与认知]]"] : []),
	];
	sections.push(`## 全局索引\n\n${globalLinks.join("\n")}`);
	return `${sections.join("\n\n")}\n`;
}
