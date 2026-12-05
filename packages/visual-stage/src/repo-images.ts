import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "@dramaticer/core";
import {
	type ImageOrganizerResult,
	type NewNodeImageInput,
	type NodeImageRecord,
	type NodeImageRedrawOptions,
	isNodeImageStatus,
} from "@dramaticer/protocol";
import { validateImagePromptRequest } from "./domain-config.js";
import { assertImageOrganizerResult } from "./domain-organizer.js";
import {
	assertNonEmptyText,
	readSqliteBoolean,
	requireStoryExists,
	serializeJson,
} from "./repo-shared.js";
import { getImageWorkflow } from "./repo-workflows.js";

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
		throw new Error(`图片 ${row.id} 的状态不合法：${row.status}`);
	}
	let organizerResult: ImageOrganizerResult | null = null;
	if (row.organizer_result !== null) {
		organizerResult = assertImageOrganizerResult(
			JSON.parse(row.organizer_result) as unknown,
			`图片 ${row.id} 的 organizerResult`,
		);
	}
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		ordinal: row.ordinal,
		status: row.status,
		request: validateImagePromptRequest(
			JSON.parse(row.request) as unknown,
			`图片 ${row.id} 的请求`,
		),
		prompt: row.prompt,
		negativePrompt: row.negative_prompt,
		insertAfterParagraph: row.insert_after_paragraph,
		title: row.title,
		organizerResult,
		promptEdited: readSqliteBoolean(
			row.prompt_edited,
			`图片 ${row.id}.prompt_edited`,
		),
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

export function listNodeImages(
	db: SqliteExtensionPort,
	nodeId: string,
): NodeImageRecord[] {
	assertNonEmptyText(nodeId, "楼层 id");
	const rows = db
		.prepare("SELECT * FROM node_images WHERE node_id = ? ORDER BY ordinal ASC")
		.all(nodeId) as NodeImageRow[];
	return rows.map(rowToNodeImage);
}

export function listNodeImagesForNodes(
	db: SqliteExtensionPort,
	nodeIds: readonly string[],
): NodeImageRecord[] {
	if (nodeIds.length === 0) return [];
	const placeholders = nodeIds.map(() => "?").join(", ");
	const rows = db
		.prepare(
			`SELECT * FROM node_images WHERE node_id IN (${placeholders}) ORDER BY node_id ASC, ordinal ASC`,
		)
		.all(...nodeIds) as NodeImageRow[];
	return rows.map(rowToNodeImage);
}

export function listStoryNodeImages(
	db: SqliteExtensionPort,
	storyId: string,
): NodeImageRecord[] {
	requireStoryExists(db, storyId, "楼层图片");
	const rows = db
		.prepare(
			"SELECT * FROM node_images WHERE story_id = ? ORDER BY created_at ASC, ordinal ASC",
		)
		.all(storyId) as NodeImageRow[];
	return rows.map(rowToNodeImage);
}

export function listPendingNodeImages(
	db: SqliteExtensionPort,
	storyId: string,
): NodeImageRecord[] {
	requireStoryExists(db, storyId, "待出图列表");
	const rows = db
		.prepare(
			`SELECT * FROM node_images
			 WHERE story_id = ? AND status = 'pending'
			 ORDER BY created_at ASC, ordinal ASC`,
		)
		.all(storyId) as NodeImageRow[];
	return rows.map(rowToNodeImage);
}

export function getNodeImage(
	db: SqliteExtensionPort,
	id: string,
): NodeImageRecord | null {
	assertNonEmptyText(id, "图片 id");
	const row = db.prepare("SELECT * FROM node_images WHERE id = ?").get(id) as
		| NodeImageRow
		| undefined;
	return row === undefined ? null : rowToNodeImage(row);
}

export function countNodeImages(
	db: SqliteExtensionPort,
	nodeId: string,
): number {
	const row = db
		.prepare("SELECT COUNT(*) AS count FROM node_images WHERE node_id = ?")
		.get(nodeId) as { readonly count: number } | undefined;
	return row?.count ?? 0;
}

export function listNodeImageNodeIds(
	db: SqliteExtensionPort,
	storyId: string,
): string[] {
	const rows = db
		.prepare("SELECT DISTINCT node_id FROM node_images WHERE story_id = ?")
		.all(storyId) as { readonly node_id: string }[];
	return rows.map((row) => row.node_id);
}

export function insertNodeImage(
	db: SqliteExtensionPort,
	input: NewNodeImageInput,
): NodeImageRecord {
	requireStoryExists(db, input.storyId, "楼层图片");
	assertNonEmptyText(input.nodeId, "楼层 id");
	assertNonEmptyText(input.workflowId, "workflow id");
	const request = validateImagePromptRequest(input.request);
	const organizerResult =
		input.organizerResult === undefined || input.organizerResult === null
			? null
			: assertImageOrganizerResult(input.organizerResult);
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyText(createdAt, "图片创建时间");
	const id = randomUUID();
	db.transaction(() => {
		const nextRow = db
			.prepare(
				"SELECT COALESCE(MAX(ordinal), -1) + 1 AS next_ordinal FROM node_images WHERE node_id = ?",
			)
			.get(input.nodeId) as { readonly next_ordinal: number } | undefined;
		const ordinal = nextRow?.next_ordinal ?? 0;
		db.prepare(
			`INSERT INTO node_images (
				id, story_id, node_id, ordinal, status, request, prompt, negative_prompt,
				insert_after_paragraph, title, organizer_result, prompt_edited,
				workflow_id, seed, attempts, file_name, media_type, width, height, error,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
		).run(
			id,
			input.storyId,
			input.nodeId,
			ordinal,
			serializeJson(request, "生图请求"),
			input.prompt ?? null,
			input.negativePrompt ?? null,
			input.insertAfterParagraph ?? null,
			input.title ?? null,
			organizerResult === null
				? null
				: serializeJson(organizerResult, "画面整理结果"),
			input.workflowId,
			input.seed,
			createdAt,
			createdAt,
		);
	})();
	const saved = getNodeImage(db, id);
	if (saved === null) {
		throw new Error(`图片记录写入后读取失败：${id}`);
	}
	return saved;
}

export function startNodeImage(
	db: SqliteExtensionPort,
	id: string,
	patch: {
		readonly prompt: string;
		readonly negativePrompt: string;
		readonly updatedAt?: string;
	},
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status !== "pending") {
		throw new Error(`图片 ${id} 状态是 ${current.status}，不能开始`);
	}
	const now = patch.updatedAt ?? new Date().toISOString();
	assertNonEmptyText(now, "图片记录的更新时间");
	db.prepare(
		`UPDATE node_images
		 SET status = 'running', prompt = ?, negative_prompt = ?, updated_at = ?
		 WHERE id = ?`,
	).run(patch.prompt, patch.negativePrompt, now, id);
	const saved = getNodeImage(db, id);
	if (saved === null) throw new Error(`图片记录读取失败：${id}`);
	return saved;
}

export function finishNodeImage(
	db: SqliteExtensionPort,
	id: string,
	output: {
		readonly fileName: string;
		readonly mediaType: string;
		readonly width: number;
		readonly height: number;
		readonly updatedAt?: string;
	},
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status !== "running") {
		throw new Error(`图片 ${id} 状态是 ${current.status}，不能标记完成`);
	}
	assertNonEmptyText(output.fileName, "图片文件名");
	assertNonEmptyText(output.mediaType, "图片媒体类型");
	if (!Number.isInteger(output.width) || output.width < 1) {
		throw new Error("图片宽度必须是正整数");
	}
	if (!Number.isInteger(output.height) || output.height < 1) {
		throw new Error("图片高度必须是正整数");
	}
	const now = output.updatedAt ?? new Date().toISOString();
	assertNonEmptyText(now, "图片记录的更新时间");
	db.prepare(
		`UPDATE node_images
		 SET status = 'done', file_name = ?, media_type = ?, width = ?, height = ?,
		     error = NULL, updated_at = ?
		 WHERE id = ?`,
	).run(
		output.fileName,
		output.mediaType,
		output.width,
		output.height,
		now,
		id,
	);
	const saved = getNodeImage(db, id);
	if (saved === null) throw new Error(`图片记录读取失败：${id}`);
	return saved;
}

export function failNodeImage(
	db: SqliteExtensionPort,
	id: string,
	input: {
		readonly error: string;
		readonly maxAttempts: number;
		readonly updatedAt?: string;
	},
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status !== "running") {
		throw new Error(`图片 ${id} 状态是 ${current.status}，不能标记失败`);
	}
	if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1) {
		throw new Error("图片记录的最大尝试次数必须是正整数");
	}
	const attempts = current.attempts + 1;
	const status = attempts >= input.maxAttempts ? "failed" : "pending";
	const now = input.updatedAt ?? new Date().toISOString();
	assertNonEmptyText(now, "图片记录的更新时间");
	db.prepare(
		`UPDATE node_images
		 SET status = ?, attempts = ?, error = ?, updated_at = ?
		 WHERE id = ?`,
	).run(
		status,
		attempts,
		input.error.length > 0 ? input.error : "出图失败",
		now,
		id,
	);
	const saved = getNodeImage(db, id);
	if (saved === null) throw new Error(`图片记录读取失败：${id}`);
	return saved;
}

export function requeueRunningNodeImages(
	db: SqliteExtensionPort,
	storyId?: string,
): number {
	const now = new Date().toISOString();
	if (storyId !== undefined) {
		const result = db
			.prepare(
				"UPDATE node_images SET status = 'pending', updated_at = ? WHERE story_id = ? AND status = 'running'",
			)
			.run(now, storyId);
		return result.changes;
	}
	const result = db
		.prepare(
			"UPDATE node_images SET status = 'pending', updated_at = ? WHERE status = 'running'",
		)
		.run(now);
	return result.changes;
}

export function retryNodeImage(
	db: SqliteExtensionPort,
	id: string,
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status !== "failed") {
		throw new Error(`只有失败的图片才能重试，当前状态为 ${current.status}`);
	}
	const now = new Date().toISOString();
	db.prepare(
		"UPDATE node_images SET status = 'pending', attempts = 0, error = NULL, updated_at = ? WHERE id = ?",
	).run(now, id);
	const saved = getNodeImage(db, id);
	if (saved === null) throw new Error(`图片记录读取失败：${id}`);
	return saved;
}

function nextSeedValue(current: number | null): number {
	let seed = Math.floor(Math.random() * 2_147_483_648);
	while (seed === current) seed = Math.floor(Math.random() * 2_147_483_648);
	return seed;
}

export function redrawNodeImage(
	db: SqliteExtensionPort,
	id: string,
	options: NodeImageRedrawOptions,
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status === "running") {
		throw new Error(`图片 ${id} 正在出图，不能重绘`);
	}
	let seed = current.seed;
	let prompt = current.prompt;
	let negativePrompt = current.negativePrompt;
	let workflowId = current.workflowId;
	let promptEdited = current.promptEdited;
	if (options.mode === "new_seed") {
		seed = nextSeedValue(current.seed);
	} else if (options.mode === "edit_prompt") {
		const text = assertNonEmptyText(options.prompt, "重绘提示词");
		prompt = text;
		if (options.negativePrompt !== undefined) {
			negativePrompt =
				options.negativePrompt === null
					? null
					: options.negativePrompt.trim() || null;
		}
		if (options.seed !== undefined) {
			if (
				typeof options.seed !== "number" ||
				!Number.isInteger(options.seed) ||
				options.seed < 0 ||
				options.seed > Number.MAX_SAFE_INTEGER
			) {
				throw new Error("图片记录的 seed 必须是非负整数");
			}
			seed = options.seed;
		}
		promptEdited = true;
	} else {
		const workflow = getImageWorkflow(db, options.workflowId);
		if (workflow === null) {
			throw new Error(`图片 workflow 不存在：${options.workflowId}`);
		}
		workflowId = workflow.id;
	}
	db.prepare(
		`UPDATE node_images
		 SET status = 'pending', attempts = 0, error = NULL,
		     prompt = ?, negative_prompt = ?, workflow_id = ?, seed = ?,
		     prompt_edited = ?, file_name = NULL, media_type = NULL,
		     width = NULL, height = NULL, updated_at = ?
		 WHERE id = ?`,
	).run(
		prompt,
		negativePrompt,
		workflowId,
		seed,
		promptEdited ? 1 : 0,
		new Date().toISOString(),
		id,
	);
	const saved = getNodeImage(db, id);
	if (saved === null) throw new Error(`图片记录读取失败：${id}`);
	return saved;
}

export function deleteNodeImage(
	db: SqliteExtensionPort,
	id: string,
): NodeImageRecord {
	const current = getNodeImage(db, id);
	if (current === null) throw new Error(`图片记录不存在：${id}`);
	if (current.status === "running") {
		throw new Error(`图片 ${id} 正在出图，不能删除`);
	}
	db.prepare("DELETE FROM node_images WHERE id = ?").run(id);
	return current;
}
