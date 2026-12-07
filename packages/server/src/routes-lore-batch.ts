import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type LoreCopyEntry,
	bumpLoreRevision,
	readLoreCopy,
	readLoreRevision,
} from "@dramaticer/core";
import {
	LORE_BATCH_ACTIONS,
	type LoreBatchAction,
	type LoreBatchResponse,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_LORE_BATCH_ENTRY_IDS = 5_000;

const LORE_BATCH_ACTION_SET: ReadonlySet<string> = new Set(LORE_BATCH_ACTIONS);

const ACTION_NOTE: Readonly<
	Record<Exclude<LoreBatchAction, "delete">, string>
> = {
	enable: "批量启用",
	disable: "批量停用",
	set_constant: "批量设为常驻",
	unset_constant: "批量取消常驻",
};

function parseLoreBatchAction(raw: unknown): LoreBatchAction {
	if (typeof raw !== "string" || !LORE_BATCH_ACTION_SET.has(raw)) {
		throw fieldError(
			"action",
			`不支持的批量操作类型：仅支持 ${LORE_BATCH_ACTIONS.join("、")}`,
		);
	}
	return raw as LoreBatchAction;
}

function parseLoreBatchEntryIds(raw: unknown): string[] {
	if (!Array.isArray(raw) || raw.length === 0) {
		throw fieldError("entryIds", "请至少选择一条设定条目");
	}
	if (raw.length > MAX_LORE_BATCH_ENTRY_IDS) {
		throw fieldError(
			"entryIds",
			`单次批量操作不能超过 ${MAX_LORE_BATCH_ENTRY_IDS} 条设定`,
		);
	}
	const deduped: string[] = [];
	const seen = new Set<string>();
	for (const [index, item] of raw.entries()) {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw fieldError(`entryIds[${index}]`, "条目 ID 必须是非空字符串");
		}
		const id = item.trim();
		if (seen.has(id)) continue;
		seen.add(id);
		deduped.push(id);
	}
	return deduped;
}

/**
 * `POST /api/stories/:id/lore/batch`：
 * 在单次 SQLite 事务内原子执行批量启停、常驻切换或删除，
 * 并且整批最多递增 1 次 `context.lore_revision`，避免触发 N 次提示词缓存重建。
 */
export async function handleLoreBatch(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireMethod(method, ["POST"]);
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["action", "entryIds"]);
	const action = parseLoreBatchAction(body.action);
	const entryIds = parseLoreBatchEntryIds(body.entryIds);
	const store = options.store;

	const view: LoreBatchResponse = store.uow.run((ports) => {
		const copyById = new Map<string, LoreCopyEntry>(
			readLoreCopy(store, storyId).map(
				(item) => [item.original.id, item] as const,
			),
		);
		const targets: LoreCopyEntry[] = [];
		for (const id of entryIds) {
			const matched = copyById.get(id);
			if (matched === undefined) {
				throw new HttpError(
					404,
					"not_found",
					`设定条目不存在或不属于当前故事：${id}`,
				);
			}
			targets.push(matched);
		}

		let updatedCount = 0;
		if (action === "delete") {
			const deleteLore = ports.sqlite.prepare(
				"DELETE FROM lore_entries WHERE story_id = ? AND id = ?",
			);
			const deleteAudit = ports.sqlite.prepare(
				"DELETE FROM import_audit_entries WHERE story_id = ? AND source = ?",
			);
			for (const item of targets) {
				const deleted = deleteLore.run(storyId, item.original.id);
				if (deleted.changes > 0) {
					updatedCount += 1;
					deleteAudit.run(storyId, item.original.source);
				}
			}
		} else {
			const headNodeId = ports.nodes.getHead(storyId)?.id ?? null;
			const createdAt = new Date().toISOString();
			const note = ACTION_NOTE[action];
			const insertEdit = ports.sqlite.prepare(
				`INSERT INTO player_edits
					(story_id, node_id, kind, target, value, locked, disabled, source, note, created_at)
				VALUES (?, ?, 'lore', ?, ?, 1, ?, 'player', ?, ?)`,
			);
			for (const item of targets) {
				const nextDisabled =
					action === "enable"
						? false
						: action === "disable"
							? true
							: item.disabled;
				const nextConstant =
					action === "set_constant"
						? true
						: action === "unset_constant"
							? false
							: item.entry.constant;
				if (
					nextDisabled === item.disabled &&
					nextConstant === item.entry.constant
				) {
					continue;
				}
				const payload = JSON.stringify({
					name: item.entry.name,
					content: item.entry.content,
					constant: nextConstant,
					keywords: [...item.entry.keywords],
				});
				insertEdit.run(
					storyId,
					headNodeId,
					item.original.id,
					payload,
					nextDisabled ? 1 : 0,
					note,
					createdAt,
				);
				updatedCount += 1;
			}
		}

		const loreRevision =
			updatedCount > 0
				? bumpLoreRevision(ports.stories, storyId)
				: readLoreRevision(ports.stories, storyId);

		return {
			storyId,
			action,
			updatedCount,
			loreRevision,
		};
	});

	sendJson(res, 200, view);
}
