import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertNovelAiParameters } from "../../domain/image-organizer.js";
import {
	ImageWorkflowInUseError,
	type ImageWorkflowRecord,
	type SaveImageWorkflowInput,
	assertComfyUiSlots,
	parseComfyUiWorkflow,
} from "../../domain/image-workflows.js";
import type { JsonValue } from "../../json.js";
import { serializeJsonValue } from "../json-value.js";
import { assertNonEmptyString } from "./shared.js";

interface ImageWorkflowRow {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly payload: string;
	readonly slots: string;
	readonly kind: string;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToImageWorkflow(row: ImageWorkflowRow): ImageWorkflowRecord {
	if (row.kind === "novelai") {
		return {
			id: row.id,
			kind: "novelai",
			name: row.name,
			provider: row.provider,
			payload: assertNovelAiParameters(
				JSON.parse(row.payload) as unknown,
				`出图模板 ${row.id} 的参数`,
			),
			slots: null,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}
	const workflow = parseComfyUiWorkflow(
		JSON.parse(row.payload) as unknown,
		`图片 workflow ${row.id} 的 payload`,
	);
	const slots = assertComfyUiSlots(
		workflow,
		JSON.parse(row.slots) as unknown,
		`图片 workflow ${row.id} 的 slots`,
	);
	return {
		id: row.id,
		kind: "comfyui",
		name: row.name,
		provider: row.provider,
		payload: workflow,
		slots,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function listImageWorkflows(
	db: Database.Database,
): ImageWorkflowRecord[] {
	const rows = db
		.prepare("SELECT * FROM image_workflows ORDER BY created_at ASC, id ASC")
		.all() as ImageWorkflowRow[];
	return rows.map(rowToImageWorkflow);
}

export function getImageWorkflow(
	db: Database.Database,
	id: string,
): ImageWorkflowRecord | null {
	assertNonEmptyString(id, "图片 workflow id");
	const row = db
		.prepare("SELECT * FROM image_workflows WHERE id = ?")
		.get(id) as ImageWorkflowRow | undefined;
	return row === undefined ? null : rowToImageWorkflow(row);
}

export function saveImageWorkflow(
	db: Database.Database,
	input: SaveImageWorkflowInput,
): ImageWorkflowRecord {
	const name = input.name.trim();
	if (name.length === 0) {
		throw new Error("图片 workflow 的 name 必须是非空字符串");
	}
	const provider = input.provider.trim();
	if (provider.length === 0) {
		throw new Error("图片 workflow 的 provider 必须是非空字符串");
	}
	let kind: "comfyui" | "novelai";
	let payload: JsonValue;
	let slots: JsonValue;
	if (input.kind === "novelai") {
		kind = "novelai";
		payload = assertNovelAiParameters(
			input.payload,
			"出图模板的参数",
		) as unknown as JsonValue;
		slots = null;
	} else {
		kind = "comfyui";
		const workflow = parseComfyUiWorkflow(
			input.payload,
			"图片 workflow 的 payload",
		);
		payload = workflow as unknown as JsonValue;
		slots = assertComfyUiSlots(
			workflow,
			input.slots,
			"图片 workflow 的 slots",
		) as unknown as JsonValue;
	}
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO image_workflows
			(id, name, provider, payload, slots, kind, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET
			provider = excluded.provider,
			kind = excluded.kind,
			payload = excluded.payload,
			slots = excluded.slots,
			updated_at = excluded.updated_at`,
	).run(
		randomUUID(),
		name,
		provider,
		serializeJsonValue(payload, "出图模板的 payload"),
		serializeJsonValue(slots, "出图模板的 slots"),
		kind,
		now,
		now,
	);
	const row = db
		.prepare("SELECT * FROM image_workflows WHERE name = ?")
		.get(name) as ImageWorkflowRow | undefined;
	if (row === undefined) {
		throw new Error(`图片 workflow 写入后读取失败：${name}`);
	}
	return rowToImageWorkflow(row);
}

export function countNodeImagesForWorkflow(
	db: Database.Database,
	workflowId: string,
): number {
	assertNonEmptyString(workflowId, "图片 workflow id");
	const row = db
		.prepare("SELECT COUNT(*) AS count FROM node_images WHERE workflow_id = ?")
		.get(workflowId) as { readonly count: number };
	return row.count;
}

export function deleteImageWorkflow(db: Database.Database, id: string): void {
	assertNonEmptyString(id, "图片 workflow id");
	db.transaction((): void => {
		const row = db
			.prepare("SELECT id FROM image_workflows WHERE id = ?")
			.get(id) as { readonly id: string } | undefined;
		if (row === undefined) {
			throw new Error(`图片 workflow 不存在：${id}`);
		}
		const imageCount = countNodeImagesForWorkflow(db, id);
		if (imageCount > 0) {
			throw new ImageWorkflowInUseError(id, imageCount);
		}
		db.prepare("DELETE FROM image_workflows WHERE id = ?").run(id);
	})();
}

export function assertImageSeed(seed: number): void {
	if (
		typeof seed !== "number" ||
		!Number.isInteger(seed) ||
		seed < 0 ||
		seed > Number.MAX_SAFE_INTEGER
	) {
		throw new Error("图片记录的 seed 必须是非负整数");
	}
}

/** 换 seed 重绘时保证新 seed 与旧的不同。 */
export function nextSeed(current: number | null): number {
	let seed = Math.floor(Math.random() * 2_147_483_648);
	while (seed === current) seed = Math.floor(Math.random() * 2_147_483_648);
	return seed;
}
