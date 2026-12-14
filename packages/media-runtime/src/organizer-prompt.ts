import {
	type JsonObject,
	type NotebookPage,
	type StoryStore,
	type TimelineNode,
	assertPlainObject,
	normalizeEntityName,
	parseJsonOutputObject,
	readNotebookPages,
	readWritingEntries,
	rejectUnknownKeys,
	renderWorldIndex,
} from "@dramaticer/core";
import {
	type CharacterOutfit,
	type CharacterVisualProfile,
	DEFAULT_IMAGE_CONFIG,
	type ImageConfig,
	type ImageOrganizerImage,
	MAX_ORGANIZER_COMPOSITION_CHARS,
	type TagLibraryGroup,
} from "@dramaticer/protocol";
import {
	groupTagLibraryEntries,
	matchTagLibraryEntries,
} from "@dramaticer/visual-stage";
import { assertImageConfig } from "./domain-config.js";
import { assertOrganizerImage } from "./domain-organizer.js";
import { visualStageStore } from "./visual-stage-store.js";

export function splitOrganizerParagraphs(raw: string): string[] {
	const text = raw.replace(/\r\n/g, "\n").trim();
	if (text.length === 0) return [];
	const blocks = text
		.split(/\n\s*\n/)
		.map((block) => block.trim())
		.filter((block) => block.length > 0);
	if (blocks.length > 1) return blocks;
	return text
		.split(/\n+/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

/** 解析模型输出；插入段落必须在目标楼层的段落数以内。 */
export function parseImageOrganizerResponse(
	text: string,
	paragraphCount: number,
	maxImages?: number,
): ImageOrganizerImage[] {
	const record = assertPlainObject(
		parseJsonOutputObject(text, "画面整理"),
		"画面整理",
	);
	rejectUnknownKeys(record, ["images"], "画面整理");
	if (!Array.isArray(record.images)) {
		throw new Error("画面整理.images 必须是数组");
	}
	if (
		record.images.length < 1 ||
		(maxImages !== undefined && record.images.length > maxImages)
	) {
		throw new Error(
			`画面整理.images 必须有 1 到 ${maxImages ?? 1} 条，实际为 ${record.images.length} 条`,
		);
	}
	return record.images.map((item, index) =>
		assertOrganizerImage(item, `画面整理.images[${index}]`, paragraphCount),
	);
}

export interface ImageOrganizerInput {
	readonly node: TimelineNode;
	readonly previous: TimelineNode | null;
	readonly paragraphs: readonly string[];
	readonly paragraphCount: number;
	readonly presentPages: readonly NotebookPage[];
	readonly worldIndexText: string | null;
	readonly tagGroups: readonly TagLibraryGroup[];
	readonly writingEntries: readonly {
		readonly name: string;
		readonly content: string;
	}[];
	readonly profiles: readonly CharacterVisualProfile[];
	readonly outfits: readonly CharacterOutfit[];
	readonly recentPrompts: readonly string[];
	readonly state: JsonObject;
}

export function readStoryImageConfig(
	store: StoryStore,
	storyId: string,
): ImageConfig {
	const raw = store.getStorySettings(storyId).imageConfig;
	if (raw === null) return DEFAULT_IMAGE_CONFIG;
	return assertImageConfig({ ...DEFAULT_IMAGE_CONFIG, ...raw });
}

function clip(text: string, maxChars: number): string {
	return text.length <= maxChars ? text : `${text.slice(0, maxChars)}…`;
}

function presentNames(store: StoryStore, node: TimelineNode): Set<string> {
	const log =
		store.getSceneLog(node.id) ?? store.getLatestSceneLogOnPath(node.id);
	if (log === null) return new Set();
	return new Set(log.present.map((name) => normalizeEntityName(name)));
}

/** 收集画面整理的全部输入；纯读取，不写库。 */
export function collectImageOrganizerInput(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	configOverride?: ImageConfig,
): ImageOrganizerInput {
	const config = configOverride ?? readStoryImageConfig(store, storyId);
	const node = store.getNode(nodeId);
	if (node === null) throw new Error(`楼层节点不存在：${nodeId}`);
	if (node.storyId !== storyId) {
		throw new Error(`楼层 ${nodeId} 不属于故事 ${storyId}`);
	}
	if (node.role !== "assistant") {
		throw new Error(`画面整理只作用于助手楼层：${nodeId}`);
	}
	const vsStore = visualStageStore(store.extensionDb);
	const path = store.getPathToNode(nodeId);
	const index = path.findIndex((item) => item.id === nodeId);
	const previous = index > 0 ? (path[index - 1] ?? null) : null;
	const paragraphs = splitOrganizerParagraphs(node.raw);
	const names = presentNames(store, node);
	const pages = readNotebookPages(store, storyId, nodeId).filter((page) =>
		names.has(normalizeEntityName(page.name)),
	);
	const world = renderWorldIndex(store, storyId, nodeId);
	const sourceText = `${previous?.raw ?? ""}\n${node.raw}`;
	const tagGroups = groupTagLibraryEntries(
		matchTagLibraryEntries(vsStore.listTagLibraryEntries(storyId), sourceText),
	);
	const writingEntries = readWritingEntries(store, storyId)
		.filter(
			(entry) =>
				entry.scope === "image_organizer" &&
				entry.enabled &&
				entry.content.trim().length > 0,
		)
		.map((entry) => ({ name: entry.name, content: entry.content }));
	const recentPrompts =
		config.recentPromptHistory === 0
			? []
			: [
					...new Set(
						[...vsStore.listStoryNodeImages(storyId)]
							.filter((image) => image.prompt !== null)
							.sort((left, right) =>
								right.createdAt.localeCompare(left.createdAt),
							)
							.map((image) => image.prompt as string),
					),
				].slice(0, config.recentPromptHistory);
	return {
		node,
		previous,
		paragraphs,
		paragraphCount: paragraphs.length,
		presentPages: pages,
		worldIndexText: world?.text ?? null,
		tagGroups,
		writingEntries,
		profiles: vsStore
			.listCharacterVisualProfiles(storyId)
			.map((record) => record.profile),
		outfits: vsStore.listCharacterOutfits(storyId),
		recentPrompts,
		state: store.getStateSnapshot(nodeId).state,
	};
}

/** 按整理输入拼用户消息；所有来源都标注清楚，模型只负责挑选。 */
export function buildImageOrganizerUserContent(
	input: ImageOrganizerInput,
): string {
	const lines: string[] = [];
	lines.push(
		`目标楼层正文（共 ${input.paragraphCount} 段；insertAfterParagraph 取 0 到 ${input.paragraphCount}，0 表示开头）：`,
	);
	if (input.paragraphs.length === 0) {
		lines.push("（这一楼没有正文）");
	} else {
		input.paragraphs.forEach((paragraph, index) => {
			lines.push(`[${index + 1}] ${clip(paragraph, 4000)}`);
		});
	}
	if (input.previous !== null) {
		lines.push("", "上一楼正文（只作上下文）：");
		lines.push(clip(input.previous.raw, 4000));
	}
	lines.push("", "在场者记事页：");
	if (input.presentPages.length === 0) {
		lines.push("（没有在场者的记事页）");
	} else {
		for (const page of input.presentPages) {
			const now = page.now.trim().length > 0 ? page.now : page.base;
			lines.push(`<记事 name="${page.name}">${clip(now, 800)}</记事>`);
		}
	}
	lines.push("", "世界索引：");
	lines.push(input.worldIndexText ?? "（没有）");
	lines.push("", "按正文命中的标签库条目（只作画法参考，不要照抄整段）：");
	if (input.tagGroups.length === 0) {
		lines.push("（没有命中）");
	} else {
		for (const group of input.tagGroups) {
			lines.push(`分类 ${group.category}：`);
			for (const entry of group.entries) {
				lines.push(
					`<标签 name="${entry.name}">${clip(entry.content, 1200)}</标签>`,
				);
			}
		}
	}
	lines.push("", "画面整理写作条目：");
	if (input.writingEntries.length === 0) {
		lines.push("（没有）");
	} else {
		for (const entry of input.writingEntries) {
			lines.push(
				`<条目 name="${entry.name}">${clip(entry.content, 2000)}</条目>`,
			);
		}
	}
	lines.push("", "已知人物与可选的服装（只写用哪一套，不要写外貌标签）：");
	if (input.profiles.length === 0) {
		lines.push("（还没有视觉档案；人物仍然可以写，但只写动作与可见部位）");
	} else {
		for (const profile of input.profiles) {
			const names = input.outfits
				.filter(
					(outfit) =>
						normalizeEntityName(outfit.character) ===
						normalizeEntityName(profile.character),
				)
				.map((outfit) => outfit.name);
			lines.push(
				`- ${profile.character}：默认 ${profile.defaultOutfit}${names.length === 0 ? "" : `；服装：${names.join("、")}`}`,
			);
		}
	}
	lines.push("", "最近出图提示词（避免重复同一个构图）：");
	if (input.recentPrompts.length === 0) {
		lines.push("（还没有出过图）");
	} else {
		for (const prompt of input.recentPrompts) {
			lines.push(`- ${clip(prompt, 800)}`);
		}
	}
	return lines.join("\n");
}

export function buildImageOrganizerSystemPrompt(
	maxImages: number,
	paragraphCount: number,
): string {
	return [
		`你是画面整理师。读完输入，为这一楼挑选 1 到 ${maxImages} 个值得画的画面，输出严格 JSON。`,
		`- insertAfterParagraph：整数 0 到 ${paragraphCount}，表示插图放在第几段之后，0 表示这一离开头。`,
		"- title：短标题，不超过 20 个字。",
		"- scene：这个画面发生了什么，一到两句；写动作、气氛、地点，不写名字以外的设定。",
		`- composition：构图、镜头与气氛标签，不超过 ${MAX_ORGANIZER_COMPOSITION_CHARS} 个字符；没有就写空字符串。`,
		"- characters：最多 4 个。每个人只写：name（用输入里的人物名）、angle（front 或 back）、body（face 只看脸、upper 上半身、full 全身）、exposure（clothed 着装、bare 裸露、hidden 这个部位不在画面里）、outfitName（可选，从这个人物的服装里选一套；不确定就写 null）、action（可选的动作短语）、negative（可选，人物级负面）、center（可选，坐标 {x,y}，取值 0 到 1）。",
		"- 不要写发型、瞳色、体型这类固定外貌；外貌由程序按视觉档案展开。",
		"- negativePrompt：可选，整张图额外的负面标签。",
		"- 人物必须是输入里出现过的名字；不要在两个人之间分配同一套服装。",
		"- 只输出一个 JSON 对象，不要解释、前后缀或代码块标记。形如：",
		`{"images":[{"insertAfterParagraph":1,"title":"…","scene":"…","composition":"…","characters":[{"name":"…","angle":"front","body":"upper","exposure":"clothed","outfitName":"…","action":"…","negative":"…","center":{"x":0.5,"y":0.5}}],"negativePrompt":"…"}]}`,
	].join("\n");
}
