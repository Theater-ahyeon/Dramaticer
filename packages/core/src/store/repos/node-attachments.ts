// StoryStore 的领域仓储：楼层多模态附件绑定（v106 node_attachments）。
import { randomUUID } from "node:crypto";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString, storyExists } from "./shared.js";

export interface NodeAttachmentRecord {
	readonly id: string;
	readonly storyId: string;
	readonly nodeId: string;
	readonly mediaId: string;
	readonly kind: string;
	readonly mimeType: string;
	readonly filename: string;
	readonly caption: string;
	readonly createdAt: string;
}

export interface CreateNodeAttachmentInput {
	readonly id?: string;
	readonly storyId: string;
	readonly nodeId: string;
	readonly mediaId: string;
	readonly kind?: string;
	readonly mimeType?: string;
	readonly filename?: string;
	readonly caption?: string;
	readonly createdAt?: string;
}

interface NodeAttachmentRow {
	readonly id: string;
	readonly story_id: string;
	readonly node_id: string;
	readonly media_id: string;
	readonly kind: string;
	readonly mime_type: string;
	readonly filename: string;
	readonly caption: string;
	readonly created_at: string;
}

function rowToNodeAttachment(row: NodeAttachmentRow): NodeAttachmentRecord {
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		mediaId: row.media_id,
		kind: row.kind,
		mimeType: row.mime_type,
		filename: row.filename,
		caption: row.caption,
		createdAt: row.created_at,
	};
}

export class NodeAttachmentsRepo extends StoreRepo {
	addNodeAttachment(input: CreateNodeAttachmentInput): NodeAttachmentRecord {
		assertNonEmptyString(input.storyId, "故事 id");
		assertNonEmptyString(input.nodeId, "楼层节点 id");
		assertNonEmptyString(input.mediaId, "媒体 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (node === null || node.storyId !== input.storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${input.nodeId}`);
		}
		const blob = this.db
			.prepare(
				"SELECT id, kind, mime_type, filename FROM media_blobs WHERE id = ?",
			)
			.get(input.mediaId) as
			| {
					readonly id: string;
					readonly kind: string;
					readonly mime_type: string;
					readonly filename: string;
			  }
			| undefined;
		if (blob === undefined) {
			throw new Error(`媒体不存在：${input.mediaId}`);
		}
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "附件 id");
		const kind =
			typeof input.kind === "string" && input.kind.trim().length > 0
				? input.kind.trim()
				: blob.kind;
		const mimeType =
			typeof input.mimeType === "string" && input.mimeType.trim().length > 0
				? input.mimeType.trim()
				: blob.mime_type;
		const filename =
			typeof input.filename === "string" ? input.filename : blob.filename;
		const caption = typeof input.caption === "string" ? input.caption : "";
		const createdAt = input.createdAt ?? new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO node_attachments
				(id, story_id, node_id, media_id, kind, mime_type, filename, caption, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				input.storyId,
				input.nodeId,
				input.mediaId,
				kind,
				mimeType,
				filename,
				caption,
				createdAt,
			);
		this.deps.cross.clearContextPacks(input.storyId);
		return {
			id,
			storyId: input.storyId,
			nodeId: input.nodeId,
			mediaId: input.mediaId,
			kind,
			mimeType,
			filename,
			caption,
			createdAt,
		};
	}

	listNodeAttachments(nodeId: string): NodeAttachmentRecord[] {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const rows = this.db
			.prepare(
				`SELECT id, story_id, node_id, media_id, kind, mime_type, filename, caption, created_at
				FROM node_attachments
				WHERE node_id = ?
				ORDER BY created_at ASC, id ASC`,
			)
			.all(nodeId) as NodeAttachmentRow[];
		return rows.map(rowToNodeAttachment);
	}

	listNodeAttachmentsForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeAttachmentRecord[]> {
		const out = new Map<string, NodeAttachmentRecord[]>();
		const unique = [...new Set(nodeIds)];
		if (unique.length === 0) return out;
		for (let i = 0; i < unique.length; i += 400) {
			const batch = unique.slice(i, i + 400);
			const placeholders = batch.map(() => "?").join(", ");
			const rows = this.db
				.prepare(
					`SELECT id, story_id, node_id, media_id, kind, mime_type, filename, caption, created_at
					FROM node_attachments
					WHERE node_id IN (${placeholders})
					ORDER BY created_at ASC, id ASC`,
				)
				.all(...batch) as NodeAttachmentRow[];
			for (const row of rows) {
				const rec = rowToNodeAttachment(row);
				const list = out.get(rec.nodeId);
				if (list === undefined) out.set(rec.nodeId, [rec]);
				else list.push(rec);
			}
		}
		return out;
	}

	listNodeAttachmentsForStory(storyId: string): NodeAttachmentRecord[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const rows = this.db
			.prepare(
				`SELECT id, story_id, node_id, media_id, kind, mime_type, filename, caption, created_at
				FROM node_attachments
				WHERE story_id = ?
				ORDER BY created_at ASC, id ASC`,
			)
			.all(storyId) as NodeAttachmentRow[];
		return rows.map(rowToNodeAttachment);
	}

	deleteNodeAttachment(storyId: string, attachmentId: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(attachmentId, "附件 id");
		const result = this.db
			.prepare("DELETE FROM node_attachments WHERE story_id = ? AND id = ?")
			.run(storyId, attachmentId);
		if (result.changes > 0) {
			this.deps.cross.clearContextPacks(storyId);
			return true;
		}
		return false;
	}
}
