import {
	buildCanonWorldIndex,
	sliceCanonEntityPage,
} from "../canon/compile.js";
import { resolveCanonCursor } from "../canon/cursor.js";
import { buildCanonWindow } from "../canon/window.js";
import type {
	ContextItemSource,
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import {
	collectDirectorLineHistoryIds,
	readPlayerIntent,
} from "../direction/lines.js";
import {
	formatWritingBlueprintSummary,
	readWritingBlueprintSummary,
} from "../direction/summary.js";
import { selectReunionMentions } from "../ledger/reunion.js";
import { readSceneGoal } from "../ledger/scene-goal.js";
import { readSceneSegments } from "../ledger/scenes.js";
import { readNotebookPages } from "../memory/notebook.js";
import {
	WORLD_INDEX_MAX_CHARS,
	renderWorldIndex,
} from "../memory/situation.js";
import {
	hasCodexL0Content,
	renderCodexCharacterL0,
	renderCodexConstantL0,
	renderCodexSceneL1,
} from "../memory/world-codex.js";
import { readStoryFeatureState } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import { createTokenEstimator } from "../tokens.js";

function contextItem(
	label: string,
	tokens: number,
	source: ContextItemSource,
): ContextTraceItem {
	return { label, tokens, source };
}

/** 相关页面里每页最多带的经历条数；更早的在归档里，检索命中时再带。 */
const PAGE_PAST_LIMIT = 6;

export interface PagesSlotProviderOptions {
	/** 当 `native.world-codex` L1 已注入在场实体当下设定时，跳过在场者的 now/base 以防重复注入。 */
	readonly skipPresentWhenCodexActive?: boolean;
}

/**
 * 相关页面（v5 §3.3 第四节）：在场者与被提到的久未出场者的记事页整页
 * （现在、底色、最近的经历）。功能页「故事记事」关掉时不注入。
 */
export function createPagesSlotProvider(
	store: StoryStore,
	options: PagesSlotProviderOptions = {},
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	const skipPresent = options.skipPresentWhenCodexActive === true;
	return {
		packKey: skipPresent ? "pages:codex" : "pages",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const features = readStoryFeatureState(
				store,
				request.storyId,
				request.featureOverrides,
			).values;
			if (features.notebook === false) return null;
			const nodeId = request.nodeId;
			const pages = readNotebookPages(store, request.storyId, nodeId);
			const binding = store.getStoryCanonBinding(request.storyId);
			const canon =
				binding === null
					? null
					: resolveCanonCursor(store, request.storyId, nodeId);
			const presentList = store.getLatestSceneLogOnPath(nodeId)?.present ?? [];
			const presentSet = new Set(presentList);
			const names: string[] = [...presentList];
			if (canon !== null) {
				for (const participant of canon.event.participants) {
					names.push(participant);
				}
			}
			if (features.reunion === true) {
				const path = store.getPathToNode(nodeId);
				const lastUser = [...path]
					.reverse()
					.find((node) => node.role === "user");
				if (lastUser !== undefined) {
					for (const mention of selectReunionMentions({
						store,
						storyId: request.storyId,
						nodeId,
						triggerText: lastUser.raw,
					})) {
						names.push(mention.candidate.name);
					}
				}
			}
			if (pages.length === 0 && canon === null) return null;
			const wanted = new Set(names);
			const notebookByName = new Map(pages.map((page) => [page.name, page]));
			const canonEntities =
				binding === null ? [] : store.listCanonCompiledEntities(binding.bookId);
			const canonByName = new Map<string, (typeof canonEntities)[number]>();
			for (const entity of canonEntities) {
				canonByName.set(entity.name, entity);
				for (const alias of entity.aliases) canonByName.set(alias, entity);
			}
			const blocks: string[] = [];
			const items: ContextTraceItem[] = [];
			const renderPage = (
				name: string,
				base: string,
				now: string,
				past: readonly string[],
				source: ContextItemSource,
			): void => {
				const omitNowBase = skipPresent && presentSet.has(name);
				const lines = [
					!omitNowBase && now.trim().length > 0 ? `现在：${now.trim()}` : null,
					!omitNowBase && base.trim().length > 0
						? `底色：${base.trim()}`
						: null,
					past.length > 0
						? `经历：\n${past.map((line) => `- ${line}`).join("\n")}`
						: null,
				].filter((line): line is string => line !== null);
				if (lines.length === 0) return;
				const block = `${name}：\n${lines.join("\n")}`;
				blocks.push(block);
				items.push(contextItem(name, estimator(block), source));
			};
			for (const page of pages) {
				if (!wanted.has(page.name)) continue;
				if (binding !== null && page.name === binding.playerEntityName)
					continue;
				const past = page.past
					.slice(-PAGE_PAST_LIMIT)
					.map(
						(entry) =>
							`${entry.fromFloor === null ? "" : `[F${entry.fromFloor}${entry.toFloor !== null && entry.toFloor !== entry.fromFloor ? `–F${entry.toFloor}` : ""}] `}${entry.text}`,
					);
				const compiled = canonByName.get(page.name);
				if (binding === null || compiled === undefined) {
					renderPage(page.name, page.base, page.now, past, {
						kind: "wiki",
						id: page.entityId,
						name: page.name,
					});
					continue;
				}
				const slice =
					binding.allowFullBookSpoilers || canon === null
						? compiled
						: sliceCanonEntityPage(compiled, canon.chapterOrdinal);
				if (slice === null) continue;
				renderPage(page.name, slice.base, page.now, past, {
					kind: "canon",
					bookId: binding.bookId,
					eventId: canon?.event.id ?? binding.startEventId,
					chapterOrdinal:
						("entries" in slice
							? slice.entries.at(-1)?.chapterOrdinal
							: slice.baseEntries.at(-1)?.chapterOrdinal) ??
						canon?.chapterOrdinal ??
						binding.startChapterOrdinal,
				});
			}
			// 原著人物还没建记事页时，游标所在章节的在场者与窗口参与者也给一页。
			for (const name of wanted) {
				if (binding === null || canon === null) break;
				if (name === binding.playerEntityName) continue;
				const compiled = canonByName.get(name);
				if (compiled === undefined) continue;
				if (compiled.name === binding.playerEntityName) continue;
				if (notebookByName.has(compiled.name)) continue;
				const slice = binding.allowFullBookSpoilers
					? compiled
					: sliceCanonEntityPage(compiled, canon.chapterOrdinal);
				if (slice === null) continue;
				renderPage(compiled.name, slice.base, "", [], {
					kind: "canon",
					bookId: binding.bookId,
					eventId: canon.event.id,
					chapterOrdinal:
						("entries" in slice
							? slice.entries.at(-1)?.chapterOrdinal
							: slice.baseEntries.at(-1)?.chapterOrdinal) ??
						canon.chapterOrdinal,
				});
			}
			if (blocks.length === 0) return null;
			return {
				messages: [
					{ role: "system", content: `相关页面：\n${blocks.join("\n\n")}` },
				],
				source: `pages:${blocks.length} 页`,
				items,
			};
		},
	};
}

export interface WorldIndexSlotProviderOptions {
	/** 当 `native.world-codex` L0 目录已在冷前缀注入时，抑制热尾缀重复输出。 */
	readonly suppressWhenCodexDirectoryActive?: boolean;
}

/**
 * 世界索引（v5 §3.1）：每个实体与每条未收的线一行，约 200 字，常驻上下文。
 * 功能页「故事记事」关掉时不注入。
 */
export function createWorldIndexSlotProvider(
	store: StoryStore,
	options: WorldIndexSlotProviderOptions = {},
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	const suppressByCodex = options.suppressWhenCodexDirectoryActive === true;
	return {
		packKey: suppressByCodex ? "world_index:codex" : "world_index",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const on =
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.notebook !== false;
			if (!on) return null;
			const binding = store.getStoryCanonBinding(request.storyId);
			if (
				suppressByCodex &&
				binding === null &&
				hasCodexL0Content(store, request.storyId)
			) {
				return null;
			}
			const index = renderWorldIndex(store, request.storyId, request.nodeId);
			const canon =
				binding === null
					? null
					: resolveCanonCursor(store, request.storyId, request.nodeId);
			if (binding === null || canon === null) {
				if (index === null) return null;
				return {
					messages: [{ role: "system", content: index.text }],
					source: `world_index:${index.lines.length} 行`,
					items: index.lines.map((line) =>
						contextItem(
							line.text.split("——")[0] ?? "",
							estimator(line.text),
							line.source,
						),
					),
				};
			}
			const book = store.getCanonBook(binding.bookId);
			const canonNames = new Set(
				store
					.listCanonCompiledEntities(binding.bookId)
					.map((entity) => entity.name),
			);
			const canonIndex = buildCanonWorldIndex(
				store,
				binding.bookId,
				binding.allowFullBookSpoilers
					? (book?.chapterCount ?? canon.chapterOrdinal)
					: canon.chapterOrdinal,
				{ maxChars: WORLD_INDEX_MAX_CHARS },
			);
			const lines: {
				readonly text: string;
				readonly source: ContextItemSource;
			}[] = [];
			for (const line of canonIndex?.lines ?? []) {
				if (line.entityName === binding.playerEntityName) continue;
				lines.push({
					text: line.text,
					source: {
						kind: "canon",
						bookId: binding.bookId,
						eventId: canon.event.id,
						chapterOrdinal: canon.chapterOrdinal,
					},
				});
			}
			for (const line of index?.lines ?? []) {
				const name = line.text.split("——")[0] ?? "";
				if (canonNames.has(name) || name === binding.playerEntityName) continue;
				lines.push({ text: line.text, source: line.source });
			}
			if (lines.length === 0) return null;
			const kept: typeof lines = [];
			let used = 0;
			for (const line of lines) {
				if (kept.length > 0 && used + line.text.length > WORLD_INDEX_MAX_CHARS)
					break;
				kept.push(line);
				used += line.text.length;
			}
			const text = ["世界索引：", ...kept.map((line) => `- ${line.text}`)].join(
				"\n",
			);
			return {
				messages: [{ role: "system", content: text }],
				source: `world_index:${kept.length} 行`,
				items: kept.map((line) =>
					contextItem(
						line.text.split("——")[0] ?? "",
						estimator(line.text),
						line.source,
					),
				),
			};
		},
	};
}

/**
 * 原著窗口（canon/05）：每轮给当前一件，推进时加接下来 1–3 件或玩家指定的
 * 件数。窗口模式、防剧透切片与死人剔除都在 `buildCanonWindow` 里完成。
 */
export function createCanonWindowSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	return {
		packKey: "canon_window",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const binding = store.getStoryCanonBinding(request.storyId);
			if (binding === null) return null;
			const node = store.getNode(request.nodeId);
			const playerMessage =
				node !== null && node.role === "user" ? node.raw : null;
			const intent = readPlayerIntent(
				playerMessage,
				request.directorPush ?? null,
			);
			const upcoming =
				binding.pendingAdvance > 0
					? binding.pendingAdvance
					: intent.kind === "push"
						? 3
						: 0;
			const window = buildCanonWindow(store, request.storyId, request.nodeId, {
				upcoming,
			});
			if (window === null) return null;
			return {
				messages: [{ role: "system", content: window.text }],
				source: window.source,
				items: window.items,
			};
		},
	};
}

/**
 * 取当前路径上最近一条现场分析；没有分析时返回 null，由 Trace 记为缺失槽位。
 */
export function createSceneSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	return {
		packKey: "scene",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const analysis = store.getLatestSceneAnalysisOnPath(request.nodeId);
			if (analysis === null) return null;
			return {
				messages: [{ role: "system", content: `现场分析：\n${analysis.text}` }],
				source: `scene:楼层 ${analysis.nodeId}，估算 ${analysis.tokenCount} token`,
				references: { sceneAnalysisNodeId: analysis.nodeId },
				items: [
					contextItem("现场分析", analysis.tokenCount, {
						kind: "scene",
						nodeId: analysis.nodeId,
					}),
				],
			};
		},
	};
}

/**
 * 当前这一场的场面卡：谁想要什么、这一场结束时应该改变什么。
 * 导演关闭时不注入；这一场还没有卡时槽位缺失。
 */
export function createSceneCardSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: "sceneCard",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const nodeId = request.nodeId;
			const mode = store.getStorySettings(request.storyId).directorConfig.mode;
			if (mode === "off") return null;
			const segments = readSceneSegments(store, nodeId);
			const current = segments.find((segment) =>
				segment.floorIds.includes(nodeId),
			);
			if (current === undefined || current.endNodeId !== null) return null;
			const card = readSceneGoal(store, request.storyId, nodeId);
			if (card === null) return null;
			const lines = card.present.map(
				(actor) => `${actor.who}想要${actor.want}`,
			);
			const content = `场面卡：\n${lines.join("\n")}\n这一场结束时应该改变：${card.change}`;
			return {
				messages: [
					{
						role: "system",
						content,
					},
				],
				source: `scene_card:楼层 ${current.startNodeId}，${card.present.length} 人`,
				items: [
					contextItem("场面卡", estimator(content), {
						kind: "scene",
						nodeId: current.startNodeId,
					}),
				],
			};
		},
	};
}

/**
 * 写作模型只看到当前卷的核心问题、最近一个里程碑的方向与本章该埋的线；
 * 完整蓝图留在导演层。没有可写的内容时返回 null，不产生空段。
 */
export function createBlueprintSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: "blueprint",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const nodeId = request.nodeId;
			const summary = readWritingBlueprintSummary(
				store.readBlueprintEntries(nodeId),
				store.readDirectorLineStates(nodeId),
				collectDirectorLineHistoryIds(store.listDirectorLinesAlongPath(nodeId)),
			);
			if (summary === null) return null;
			const formatted = formatWritingBlueprintSummary(summary);
			if (formatted === null) return null;
			const items: ContextTraceItem[] = [];
			if (summary.volume !== null) {
				const { id, title, coreQuestion } = summary.volume;
				if (title.length > 0 || coreQuestion.length > 0) {
					items.push(
						contextItem(
							title.length === 0 ? "当前卷" : `当前卷：${title}`,
							estimator(`${title}${coreQuestion}`),
							{ kind: "outline", id },
						),
					);
				}
			}
			if (summary.milestone !== null) {
				items.push(
					contextItem("最近的里程碑", estimator(summary.milestone.want), {
						kind: "outline",
						id: summary.milestone.id,
					}),
				);
			}
			if (summary.seeds.length > 0) {
				const id = summary.milestone?.id ?? summary.volume?.id ?? "blueprint";
				items.push(
					contextItem(
						`本章该埋的线 ${summary.seeds.length} 条`,
						estimator(summary.seeds.join("\n")),
						{ kind: "outline", id },
					),
				);
			}
			return {
				messages: [{ role: "system", content: formatted.text }],
				source: formatted.source,
				items,
			};
		},
	};
}

/**
 * `native.world-codex` L0 角色槽位（BP1 冷前缀）：
 * 当存在 `protagonist`/`main` 原生角色档案时渲染核心花名册并抑制原始 `characterPrompt` 防双注入；
 * 旧故事尚无原生档案时惰性回退 `characterPrompt`。
 */
export function createCodexCharacterSlotProvider(
	store: StoryStore,
	characterPrompt: string | null,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: `codex_character:${characterPrompt ?? ""}`,
		provide(request): ContextSlotContent | null {
			const rendered = renderCodexCharacterL0(
				store,
				request.storyId,
				request.nodeId,
				characterPrompt,
				estimator,
			);
			if (rendered === null) return null;
			return {
				messages: [{ role: "system", content: rendered.text }],
				source: rendered.source,
				items: rendered.items,
			};
		},
	};
}

/** `native.world-codex` L0 世界骨架槽位（BP1 冷前缀）：世界公理 + 全实体一句话目录 + 开放伏笔索引。 */
export function createCodexConstantSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: "codex_constant",
		provide(request): ContextSlotContent | null {
			const rendered = renderCodexConstantL0(
				store,
				request.storyId,
				request.nodeId,
				estimator,
			);
			if (rendered === null) return null;
			return {
				messages: [{ role: "system", content: rendered.text }],
				source: rendered.source,
				items: rendered.items,
			};
		},
	};
}

/** `native.world-codex` L1 场景确定性加载（0-LLM，热尾缀）：当前地点/在场人物/互动物品 + 一跳关联边。 */
export function createCodexDynamicSlotProvider(
	store: StoryStore,
): ContextSlotProvider {
	const estimator = createTokenEstimator();
	return {
		packKey: "codex_dynamic",
		provide(request): ContextSlotContent | null {
			if (request.nodeId === null) return null;
			const rendered = renderCodexSceneL1(
				store,
				request.storyId,
				request.nodeId,
				estimator,
			);
			if (rendered === null) return null;
			return {
				messages: [{ role: "system", content: rendered.text }],
				source: rendered.source,
				items: rendered.items,
			};
		},
	};
}
