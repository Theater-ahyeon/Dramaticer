import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "@dramaticer/core";
import type {
	ImageWorkflowRecord,
	SaveImageWorkflowInput,
} from "@dramaticer/protocol";
import { ImageWorkflowInUseError } from "./domain-config.js";
import { assertNovelAiParameters } from "./domain-organizer.js";
import {
	assertComfyUiSlots,
	parseComfyUiWorkflow,
} from "./domain-workflows.js";
import { assertNonEmptyText, serializeJson } from "./repo-shared.js";

interface ImageWorkflowRow {
	readonly id: string;
	readonly kind: string;
	readonly name: string;
	readonly provider: string;
	readonly payload: string;
	readonly slots: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToImageWorkflow(row: ImageWorkflowRow): ImageWorkflowRecord {
	if (row.kind === "openai") {
		const payload = JSON.parse(row.payload) as unknown;
		if (
			typeof payload !== "object" ||
			payload === null ||
			Array.isArray(payload) ||
			!("model" in payload) ||
			typeof payload.model !== "string" ||
			payload.model.trim().length === 0 ||
			!("size" in payload) ||
			typeof payload.size !== "string" ||
			!("quality" in payload) ||
			typeof payload.quality !== "string"
		) {
			throw new Error(`OpenAI 模板 ${row.name} 的参数不合法`);
		}
		return {
			id: row.id,
			kind: "openai",
			name: row.name,
			provider: row.provider,
			payload: {
				model: payload.model,
				size: payload.size,
				quality: payload.quality,
			},
			slots: null,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}
	if (row.kind === "mcp") {
		const payload = JSON.parse(row.payload) as unknown;
		if (
			typeof payload !== "object" ||
			payload === null ||
			Array.isArray(payload) ||
			!("serverId" in payload) ||
			typeof payload.serverId !== "string" ||
			payload.serverId.trim().length === 0 ||
			!("toolName" in payload) ||
			typeof payload.toolName !== "string" ||
			payload.toolName.trim().length === 0
		) {
			throw new Error(`MCP 模板 ${row.name} 的绑定不合法`);
		}
		return {
			id: row.id,
			kind: "mcp",
			name: row.name,
			provider: row.provider,
			payload: { serverId: payload.serverId, toolName: payload.toolName },
			slots: null,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}
	if (row.kind === "novelai") {
		return {
			id: row.id,
			kind: "novelai",
			name: row.name,
			provider: row.provider,
			payload: assertNovelAiParameters(
				JSON.parse(row.payload) as unknown,
				`NovelAI 模板 ${row.name}`,
			),
			slots: null,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}
	if (row.kind === "comfyui") {
		const payload = parseComfyUiWorkflow(
			JSON.parse(row.payload) as unknown,
			`图片 workflow ${row.name}`,
		);
		const slots = assertComfyUiSlots(
			payload,
			row.slots === null ? null : (JSON.parse(row.slots) as unknown),
			`图片 workflow ${row.name} 的插槽`,
		);
		return {
			id: row.id,
			kind: "comfyui",
			name: row.name,
			provider: row.provider,
			payload,
			slots,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
		};
	}
	throw new Error(`未知的图片 workflow 类型：${row.kind}`);
}

export function listImageWorkflows(
	db: SqliteExtensionPort,
): ImageWorkflowRecord[] {
	const rows = db
		.prepare("SELECT * FROM image_workflows ORDER BY created_at ASC, id ASC")
		.all() as ImageWorkflowRow[];
	return rows.map(rowToImageWorkflow);
}

export function getImageWorkflow(
	db: SqliteExtensionPort,
	id: string,
): ImageWorkflowRecord | null {
	assertNonEmptyText(id, "workflow id");
	const row = db
		.prepare("SELECT * FROM image_workflows WHERE id = ?")
		.get(id) as ImageWorkflowRow | undefined;
	return row === undefined ? null : rowToImageWorkflow(row);
}

export function countNodeImagesForWorkflow(
	db: SqliteExtensionPort,
	workflowId: string,
): number {
	const row = db
		.prepare("SELECT COUNT(*) AS count FROM node_images WHERE workflow_id = ?")
		.get(workflowId) as { readonly count: number } | undefined;
	return row?.count ?? 0;
}

export function saveImageWorkflow(
	db: SqliteExtensionPort,
	input: SaveImageWorkflowInput,
): ImageWorkflowRecord {
	const name = assertNonEmptyText(input.name, "workflow 名称");
	const provider = assertNonEmptyText(input.provider, "workflow provider");
	const now = new Date().toISOString();
	let kind: "comfyui" | "novelai" | "openai" | "mcp";
	let payloadJson: string;
	let slotsJson: string;
	if (input.kind === "openai") {
		if (
			input.payload.model.trim().length === 0 ||
			input.payload.size.trim().length === 0 ||
			input.payload.quality.trim().length === 0
		) {
			throw new Error("OpenAI 模板参数不能为空");
		}
		kind = "openai";
		payloadJson = serializeJson(input.payload, "OpenAI 参数");
		slotsJson = serializeJson(null, "OpenAI slots");
	} else if (input.kind === "mcp") {
		if (
			input.payload.serverId.trim().length === 0 ||
			input.payload.toolName.trim().length === 0
		) {
			throw new Error("MCP 模板必须指定服务器与工具");
		}
		kind = "mcp";
		payloadJson = serializeJson(input.payload, "MCP 绑定");
		slotsJson = serializeJson(null, "MCP slots");
	} else if (input.kind === "novelai") {
		kind = "novelai";
		const params = assertNovelAiParameters(input.payload, "NovelAI 参数");
		payloadJson = serializeJson(params, "NovelAI 参数");
		slotsJson = serializeJson(null, "NovelAI slots");
	} else {
		kind = "comfyui";
		const workflow = parseComfyUiWorkflow(input.payload, "workflow");
		const slots = assertComfyUiSlots(workflow, input.slots, "slots");
		payloadJson = serializeJson(workflow, "workflow");
		slotsJson = serializeJson(slots, "slots");
	}
	const existing = db
		.prepare("SELECT id FROM image_workflows WHERE name = ?")
		.get(name) as { readonly id: string } | undefined;
	const id = existing?.id ?? randomUUID();
	if (existing === undefined) {
		db.prepare(
			`INSERT INTO image_workflows (id, kind, name, provider, payload, slots, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(id, kind, name, provider, payloadJson, slotsJson, now, now);
	} else {
		db.prepare(
			`UPDATE image_workflows
			 SET kind = ?, provider = ?, payload = ?, slots = ?, updated_at = ?
			 WHERE id = ?`,
		).run(kind, provider, payloadJson, slotsJson, now, id);
	}
	const saved = getImageWorkflow(db, id);
	if (saved === null) {
		throw new Error(`图片 workflow 保存后读取失败：${name}`);
	}
	return saved;
}

export function deleteImageWorkflow(db: SqliteExtensionPort, id: string): void {
	assertNonEmptyText(id, "workflow id");
	db.transaction((): void => {
		const row = db
			.prepare("SELECT id FROM image_workflows WHERE id = ?")
			.get(id) as { readonly id: string } | undefined;
		if (row === undefined) {
			throw new Error(`图片 workflow 不存在：${id}`);
		}
		const count = countNodeImagesForWorkflow(db, id);
		if (count > 0) {
			throw new ImageWorkflowInUseError(id, count);
		}
		db.prepare("DELETE FROM image_workflows WHERE id = ?").run(id);
	})();
}
