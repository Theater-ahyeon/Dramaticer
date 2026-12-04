// StoryStore 的领域仓储：出图工作流与楼层插图（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import { randomUUID } from "node:crypto";
import { validateImagePromptRequest } from "../../domain/image-config.js";
import { assertImageOrganizerResult } from "../../domain/image-organizer.js";
import type {
	CharacterOutfit,
	CharacterOutfitInput,
	SaveCharacterOutfitsInput,
} from "../../domain/image-profiles.js";
import type {
	SaveTagLibraryEntriesInput,
	TagLibraryEntry,
	TagLibraryEntryInput,
} from "../../domain/image-vocabulary.js";
import {
	type ImageWorkflowRecord,
	type NewNodeImageInput,
	type NodeImageRecord,
	type NodeImageRedrawOptions,
	type SaveImageWorkflowInput,
	isNodeImageStatus,
} from "../../domain/image-workflows.js";
import { serializeJsonValue } from "../json-value.js";
import { StoreRepo } from "./base.js";
import {
	deleteCharacterOutfit,
	listCharacterOutfits,
	listTagLibraryEntries,
	replaceCharacterOutfits,
	replaceTagLibraryEntries,
	upsertCharacterOutfit,
	upsertTagLibraryEntry,
} from "./images-library.js";
import {
	assertImageSeed,
	countNodeImagesForWorkflow,
	deleteImageWorkflow,
	getImageWorkflow,
	listImageWorkflows,
	nextSeed,
	saveImageWorkflow,
} from "./images-workflows.js";
import { assertNonEmptyString } from "./shared.js";

interface NodeImageRow {
	readonly id: string;
	readonly story_id: string;
	readonly node_id: string;
	readonly ordinal: number;
	readonly status: string;
	readonly request: string;
	readonly prompt: string | null;
	readonly negative_prompt: string | null;
	readonly insert_after_paragraph: number | null;
	readonly title: string | null;
	readonly organizer_result: string | null;
	readonly prompt_edited: number;
	readonly workflow_id: string;
	readonly seed: number | null;
	readonly attempts: number;
	readonly file_name: string | null;
	readonly media_type: string | null;
	readonly width: number | null;
	readonly height: number | null;
	readonly error: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToNodeImage(row: NodeImageRow): NodeImageRecord {
	if (!isNodeImageStatus(row.status)) {
		throw new Error(`图片记录 ${row.id} 的状态不合法：${row.status}`);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		ordinal: row.ordinal,
		status: row.status,
		request: validateImagePromptRequest(
			JSON.parse(row.request) as unknown,
			`图片记录 ${row.id} 的 request`,
		),
		prompt: row.prompt,
		negativePrompt: row.negative_prompt,
		insertAfterParagraph: row.insert_after_paragraph,
		title: row.title,
		organizerResult:
			row.organizer_result === null
				? null
				: assertImageOrganizerResult(
						JSON.parse(row.organizer_result) as unknown,
						`图片记录 ${row.id} 的 organizerResult`,
					),
		promptEdited: row.prompt_edited === 1,
		workflowId: row.workflow_id,
		seed: row.seed,
		attempts: row.attempts,
		fileName: row.file_name,
		mediaType: row.media_type,
		width: row.width,
		height: row.height,
		error: row.error,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class ImagesRepo extends StoreRepo {
	/** 列出所有 workflow，按创建顺序。 */
	listImageWorkflows(): ImageWorkflowRecord[] {
		return listImageWorkflows(this.db);
	}

	/** 读取一个 workflow；不存在时返回 null。 */
	getImageWorkflow(id: string): ImageWorkflowRecord | null {
		return getImageWorkflow(this.db, id);
	}

	/** 保存 workflow；同名导入更新同一行，id 与创建时间不变。 */
	saveImageWorkflow(input: SaveImageWorkflowInput): ImageWorkflowRecord {
		return saveImageWorkflow(this.db, input);
	}

	/** 删除没有被图片记录引用的 workflow。 */
	deleteImageWorkflow(id: string): void {
		deleteImageWorkflow(this.db, id);
	}

	/** 统计引用某个 workflow 的图片记录数。 */
	countNodeImagesForWorkflow(workflowId: string): number {
		return countNodeImagesForWorkflow(this.db, workflowId);
	}

	/** 楼层上的图片记录，按 ordinal 排序。 */
	listNodeImages(nodeId: string): NodeImageRecord[] {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const rows = this.db
			.prepare(
				"SELECT * FROM node_images WHERE node_id = ? ORDER BY ordinal ASC",
			)
			.all(nodeId) as NodeImageRow[];
		return rows.map(rowToNodeImage);
	}

	/** 一批楼层上的图片记录，一次查询完成，按楼层与序号排序。 */
	listNodeImagesForNodes(nodeIds: readonly string[]): NodeImageRecord[] {
		const unique = [...new Set(nodeIds)];
		if (unique.length === 0) return [];
		for (const nodeId of unique) {
			assertNonEmptyString(nodeId, "楼层节点 id");
		}
		const placeholders = unique.map(() => "?").join(", ");
		const rows = this.db
			.prepare(
				`SELECT * FROM node_images WHERE node_id IN (${placeholders})
				ORDER BY node_id ASC, ordinal ASC`,
			)
			.all(...unique) as NodeImageRow[];
		return rows.map(rowToNodeImage);
	}

	/** 故事里全部图片记录，按楼层与序号排序。 */
	listStoryNodeImages(storyId: string): NodeImageRecord[] {
		assertNonEmptyString(storyId, "故事 id");
		const rows = this.db
			.prepare(
				"SELECT * FROM node_images WHERE story_id = ? ORDER BY node_id ASC, ordinal ASC",
			)
			.all(storyId) as NodeImageRow[];
		return rows.map(rowToNodeImage);
	}

	/** 按创建顺序读取待出图的记录；不传 limit 时返回全部。 */
	listPendingNodeImages(storyId: string, limit?: number): NodeImageRecord[] {
		assertNonEmptyString(storyId, "故事 id");
		if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
			throw new Error("待出图记录的条数必须是正整数");
		}
		const rows = this.db
			.prepare(
				`SELECT * FROM node_images
				WHERE story_id = ? AND status = 'pending'
				ORDER BY created_at ASC, id ASC
				LIMIT ?`,
			)
			.all(storyId, limit ?? -1) as NodeImageRow[];
		return rows.map(rowToNodeImage);
	}

	getNodeImage(id: string): NodeImageRecord | null {
		assertNonEmptyString(id, "图片记录 id");
		const row = this.db
			.prepare("SELECT * FROM node_images WHERE id = ?")
			.get(id) as NodeImageRow | undefined;
		return row === undefined ? null : rowToNodeImage(row);
	}

	/** 楼层已经接受了多少张图；失败的行也占一个位次。 */
	countNodeImages(nodeId: string): number {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const row = this.db
			.prepare("SELECT COUNT(*) AS count FROM node_images WHERE node_id = ?")
			.get(nodeId) as { readonly count: number };
		return row.count;
	}

	/** 故事里出现过图片的楼层 id，用来计算两次出图之间的楼层间隔。 */
	listNodeImageNodeIds(storyId: string): string[] {
		assertNonEmptyString(storyId, "故事 id");
		const rows = this.db
			.prepare(
				"SELECT DISTINCT node_id FROM node_images WHERE story_id = ? ORDER BY node_id ASC",
			)
			.all(storyId) as { readonly node_id: string }[];
		return rows.map((row) => row.node_id);
	}

	/** 登记一条待出图记录；序号在同一楼层的写入事务里递增。 */
	insertNodeImage(input: NewNodeImageInput): NodeImageRecord {
		assertNonEmptyString(input.storyId, "图片记录的故事 id");
		assertNonEmptyString(input.nodeId, "图片记录的楼层 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		const node = this.deps.nodes.getNode(input.nodeId);
		if (node === null) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`图片记录的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		if (node.role !== "assistant") {
			throw new Error(`图片只能挂在助手楼层上：${input.nodeId}`);
		}
		const request = validateImagePromptRequest(input.request);
		if (input.seed !== null) {
			if (
				typeof input.seed !== "number" ||
				!Number.isInteger(input.seed) ||
				input.seed < 0 ||
				input.seed > Number.MAX_SAFE_INTEGER
			) {
				throw new Error("图片记录的 seed 必须是非负整数或 null");
			}
		}
		if (this.getImageWorkflow(input.workflowId) === null) {
			throw new Error(`图片 workflow 不存在：${input.workflowId}`);
		}
		const prompt = input.prompt ?? null;
		if (prompt !== null && typeof prompt !== "string") {
			throw new Error("图片记录的 prompt 必须是字符串或 null");
		}
		const negativePrompt = input.negativePrompt ?? null;
		if (negativePrompt !== null && typeof negativePrompt !== "string") {
			throw new Error("图片记录的 negativePrompt 必须是字符串或 null");
		}
		const insertAfterParagraph = input.insertAfterParagraph ?? null;
		if (
			insertAfterParagraph !== null &&
			(!Number.isInteger(insertAfterParagraph) || insertAfterParagraph < 0)
		) {
			throw new Error("图片记录的 insertAfterParagraph 必须是非负整数或 null");
		}
		const title = input.title ?? null;
		if (
			title !== null &&
			(typeof title !== "string" || title.trim().length === 0)
		) {
			throw new Error("图片记录的 title 必须是非空字符串或 null");
		}
		const organizerResult =
			input.organizerResult === undefined || input.organizerResult === null
				? null
				: assertImageOrganizerResult(input.organizerResult);
		if (organizerResult !== null && prompt === null) {
			throw new Error("带整理结果的图片记录必须同时给出展开后的 prompt");
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "图片记录的创建时间");
		const id = randomUUID();
		this.db.transaction((): void => {
			const next = this.db
				.prepare(
					"SELECT COALESCE(MAX(ordinal), -1) + 1 AS ordinal FROM node_images WHERE node_id = ?",
				)
				.get(input.nodeId) as { readonly ordinal: number };
			this.db
				.prepare(
					`INSERT INTO node_images
						(id, story_id, node_id, ordinal, status, request, prompt,
						 negative_prompt, insert_after_paragraph, title, organizer_result,
						 workflow_id, seed, attempts, created_at, updated_at)
					VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
				)
				.run(
					id,
					input.storyId,
					input.nodeId,
					next.ordinal,
					serializeJsonValue(request, "图片记录的 request"),
					prompt,
					negativePrompt,
					insertAfterParagraph,
					title,
					organizerResult === null
						? null
						: serializeJsonValue(organizerResult, "图片记录的 organizerResult"),
					input.workflowId,
					input.seed,
					createdAt,
					createdAt,
				);
		})();
		const saved = this.getNodeImage(id);
		if (saved === null) {
			throw new Error(`图片记录写入后读取失败：${id}`);
		}
		return saved;
	}

	/** 把待出图记录标为执行中，并写入编译后的提示词。 */
	startNodeImage(
		id: string,
		input: {
			readonly prompt: string;
			readonly negativePrompt: string;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status !== "pending") {
			throw new Error(
				`图片记录 ${id} 的状态是 ${image.status}，只有 pending 可以开始执行`,
			);
		}
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "图片记录的更新时间");
		this.db
			.prepare(
				`UPDATE node_images
				SET status = 'running', prompt = ?, negative_prompt = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(input.prompt, input.negativePrompt, updatedAt, id);
		return this.#requireNodeImage(id);
	}

	/** 出图完成：写入文件元数据与宽高。 */
	finishNodeImage(
		id: string,
		input: {
			readonly fileName: string;
			readonly mediaType: string;
			readonly width: number;
			readonly height: number;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status !== "running") {
			throw new Error(
				`图片记录 ${id} 的状态是 ${image.status}，只有 running 可以完成`,
			);
		}
		assertNonEmptyString(input.fileName, "图片文件名");
		assertNonEmptyString(input.mediaType, "图片媒体类型");
		if (!Number.isInteger(input.width) || input.width < 1) {
			throw new Error("图片宽度必须是正整数");
		}
		if (!Number.isInteger(input.height) || input.height < 1) {
			throw new Error("图片高度必须是正整数");
		}
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "图片记录的更新时间");
		this.db
			.prepare(
				`UPDATE node_images
				SET status = 'done', file_name = ?, media_type = ?, width = ?,
					height = ?, error = NULL, updated_at = ?
				WHERE id = ?`,
			)
			.run(
				input.fileName,
				input.mediaType,
				input.width,
				input.height,
				updatedAt,
				id,
			);
		return this.#requireNodeImage(id);
	}

	/** 单行失败：累计次数，达到上限后标为失败，否则退回待办。 */
	failNodeImage(
		id: string,
		input: {
			readonly error: string;
			readonly maxAttempts: number;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status !== "running") {
			throw new Error(
				`图片记录 ${id} 的状态是 ${image.status}，只有 running 可以失败`,
			);
		}
		if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1) {
			throw new Error("图片记录的最大尝试次数必须是正整数");
		}
		const attempts = image.attempts + 1;
		const status = attempts >= input.maxAttempts ? "failed" : "pending";
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "图片记录的更新时间");
		this.db
			.prepare(
				`UPDATE node_images
				SET status = ?, attempts = ?, error = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(
				status,
				attempts,
				input.error.length > 0 ? input.error : "出图失败",
				updatedAt,
				id,
			);
		return this.#requireNodeImage(id);
	}

	/**
	 * 进程在执行中途退出后，running 行不会被任务取到；启动时退回 pending。
	 * 失败次数只在真正失败时累计，这里不改。
	 */
	requeueRunningNodeImages(storyId?: string): number {
		if (storyId !== undefined) assertNonEmptyString(storyId, "故事 id");
		const result = this.db
			.prepare(
				`UPDATE node_images
				SET status = 'pending', updated_at = @updatedAt
				WHERE status = 'running' AND (@storyId IS NULL OR story_id = @storyId)`,
			)
			.run({
				storyId: storyId ?? null,
				updatedAt: new Date().toISOString(),
			});
		return result.changes;
	}

	/** 手动重试：只接受 failed 行，退回 pending 并清零失败次数。 */
	retryNodeImage(id: string): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status !== "failed") {
			throw new Error(
				`图片记录 ${id} 的状态是 ${image.status}，只有 failed 可以重试`,
			);
		}
		this.db
			.prepare(
				`UPDATE node_images
				SET status = 'pending', attempts = 0, error = NULL, updated_at = ?
				WHERE id = ?`,
			)
			.run(new Date().toISOString(), id);
		return this.#requireNodeImage(id);
	}

	/**
	 * 重绘：换 seed、改提示词或换模板。三种方式都清空旧图片元数据并退回待出图，
	 * 楼层原文不动。改过的提示词会留下标记，出图时不再套用旧的整理展开结果。
	 */
	redrawNodeImage(
		id: string,
		options: NodeImageRedrawOptions,
	): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status === "running") {
			throw new Error(`图片记录 ${id} 正在出图，不能重绘`);
		}
		let seed = image.seed;
		let prompt = image.prompt;
		let negativePrompt = image.negativePrompt;
		let workflowId = image.workflowId;
		let promptEdited = image.promptEdited;
		if (options.mode === "new_seed") {
			seed = nextSeed(image.seed);
		} else if (options.mode === "edit_prompt") {
			const text = options.prompt.trim();
			if (text.length === 0) {
				throw new Error("图片记录的新提示词不能为空");
			}
			prompt = text;
			if (options.negativePrompt !== undefined) {
				negativePrompt =
					options.negativePrompt === null
						? null
						: options.negativePrompt.trim() || null;
			}
			if (options.seed !== undefined) {
				assertImageSeed(options.seed);
				seed = options.seed;
			}
			promptEdited = true;
		} else {
			const target = options.workflowId.trim();
			if (this.getImageWorkflow(target) === null) {
				throw new Error(`图片 workflow 不存在：${target}`);
			}
			workflowId = target;
		}
		this.db
			.prepare(
				`UPDATE node_images
				SET status = 'pending', attempts = 0, error = NULL,
					prompt = ?, negative_prompt = ?, workflow_id = ?, seed = ?,
					prompt_edited = ?, file_name = NULL, media_type = NULL,
					width = NULL, height = NULL, updated_at = ?
				WHERE id = ?`,
			)
			.run(
				prompt,
				negativePrompt,
				workflowId,
				seed,
				promptEdited ? 1 : 0,
				new Date().toISOString(),
				id,
			);
		return this.#requireNodeImage(id);
	}

	/** 删除一条插图记录；不触动楼层原文，已生成的文件由调用方清理。 */
	deleteNodeImage(id: string): NodeImageRecord {
		const image = this.#requireNodeImage(id);
		if (image.status === "running") {
			throw new Error(`图片记录 ${id} 正在出图，不能删除`);
		}
		this.db.prepare("DELETE FROM node_images WHERE id = ?").run(id);
		return image;
	}

	/** 故事里的独立服装，按人物与名称排序。 */
	listCharacterOutfits(storyId: string): CharacterOutfit[] {
		return listCharacterOutfits(this.db, (id) => this.storyExists(id), storyId);
	}

	/** 整体替换故事的服装表；删除不在新列表里的行。 */
	replaceCharacterOutfits(input: SaveCharacterOutfitsInput): CharacterOutfit[] {
		return replaceCharacterOutfits(
			this.db,
			(id) => this.storyExists(id),
			input,
		);
	}

	/** 按人物与名称写入一套服装；同名更新，同一人物只保留一套默认。 */
	upsertCharacterOutfit(input: CharacterOutfitInput): CharacterOutfit {
		return upsertCharacterOutfit(this.db, (id) => this.storyExists(id), input);
	}

	deleteCharacterOutfit(id: string): void {
		deleteCharacterOutfit(this.db, id);
	}

	/** 故事的标签库条目，加上全局条目，按分类、优先级与名称排序。 */
	listTagLibraryEntries(storyId: string): TagLibraryEntry[] {
		return listTagLibraryEntries(
			this.db,
			(id) => this.storyExists(id),
			storyId,
		);
	}

	/** 整体替换故事自己的标签库；全局条目不在替换范围内。 */
	replaceTagLibraryEntries(
		input: SaveTagLibraryEntriesInput,
	): TagLibraryEntry[] {
		return replaceTagLibraryEntries(
			this.db,
			(id) => this.storyExists(id),
			input,
		);
	}

	/** 写入一条标签库条目；已存在同 id 时更新。 */
	upsertTagLibraryEntry(input: TagLibraryEntryInput): TagLibraryEntry {
		return upsertTagLibraryEntry(this.db, (id) => this.storyExists(id), input);
	}

	#requireNodeImage(id: string): NodeImageRecord {
		const image = this.getNodeImage(id);
		if (image === null) throw new Error(`图片记录不存在：${id}`);
		return image;
	}
}
