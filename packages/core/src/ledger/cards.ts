import { createHash } from "node:crypto";
import {
	LEDGER_CHANGE_CARD_SOURCES,
	LEDGER_CHANGE_CARD_STATUSES,
	type LedgerBeforeEntry,
	type LedgerChangeCard,
	type LedgerChangeCardDiff,
	LedgerChangeCardError,
	type LedgerChangeCardErrorCode,
	type LedgerChangeCardSource,
	type LedgerChangeCardStatus,
	type NewLedgerChangeCardInput,
	assertLedgerBeforeEntries,
	assertLedgerChangeCardDiff,
	assertLedgerChangeCardDiffs,
	isLedgerChangeCardStatus,
} from "../domain/ledger-records.js";
import { type JsonObject, isJsonObject } from "../json.js";
import { readStateValue } from "../state.js";
import type { StoryStore } from "../store/story-store.js";
import type { NewStateDiff } from "../timeline.js";
import { readLedger } from "./read.js";
import { validateLedgerDiff } from "./schema.js";
import { userWillStableId } from "./user-will.js";

export {
	LEDGER_CHANGE_CARD_SOURCES,
	LEDGER_CHANGE_CARD_STATUSES,
	type LedgerBeforeEntry,
	type LedgerChangeCard,
	type LedgerChangeCardDiff,
	LedgerChangeCardError,
	type LedgerChangeCardErrorCode,
	type LedgerChangeCardSource,
	type LedgerChangeCardStatus,
	type NewLedgerChangeCardInput,
	assertLedgerBeforeEntries,
	assertLedgerChangeCardDiff,
	assertLedgerChangeCardDiffs,
	isLedgerChangeCardStatus,
};

/** `userWill` 台账路径的第一段。 */
const USER_WILL_NAMESPACE = "userWill";

/**
 * 变更卡 id：全部组成部分规范化后取摘要，同样的内容永远得到同一个 id，
 * 后台任务重跑不会产生重复卡片。
 */
export function ledgerChangeCardId(parts: readonly string[]): string {
	const digest = createHash("sha256")
		.update(parts.join("\u0000"))
		.digest("hex");
	return `card-${digest.slice(0, 16)}`;
}

/** 从台账快照读出某条修改的原值，作为变更卡的 before 记录。 */
export function readBeforeEntry(
	state: JsonObject,
	path: readonly string[],
): LedgerBeforeEntry {
	const value = readStateValue(state, path);
	if (value === undefined) return { path: [...path], existed: false };
	return { path: [...path], existed: true, value };
}

export interface PlayerLedgerEdit {
	/** 玩家写下的修改说明；批准时同时作为用户意志的纠正记入。 */
	readonly text: string;
	readonly diffs: readonly LedgerChangeCardDiff[];
}

/**
 * 玩家直接编辑台账：把改值与删除写成来源为 `player` 的待定变更卡，`before`
 * 取当前 head 路径上的原值，批准前台账不变。删除不存在的路径直接拒绝；
 * 同一个 head 上内容相同的编辑复用同一张卡，重复提交不新增。
 */
export function createPlayerLedgerChangeCard(
	store: StoryStore,
	storyId: string,
	edit: PlayerLedgerEdit,
	options: { readonly createdAt?: string } = {},
): LedgerChangeCard {
	const text = edit.text.trim();
	if (text.length === 0) {
		throw new Error("变更卡的说明必须是非空字符串");
	}
	const diffs = assertLedgerChangeCardDiffs(edit.diffs, "diffs");
	if (diffs.length === 0) {
		throw new Error("变更卡至少要有一条修改");
	}
	const head = store.getHead(storyId);
	if (head === null) {
		throw new Error(`故事 ${storyId} 还没有楼层，不能编辑台账`);
	}
	const state = store.getStateSnapshot(head.id).state;
	const before = diffs.map((diff) => readBeforeEntry(state, diff.path));
	for (const [index, entry] of before.entries()) {
		const diff = diffs[index] as LedgerChangeCardDiff;
		if (diff.op === "delete" && !entry.existed) {
			throw new Error(
				`diffs[${index}].path 指向的台账路径不存在：${JSON.stringify(diff.path)}`,
			);
		}
	}
	const id = ledgerChangeCardId([
		"player-edit",
		storyId,
		head.id,
		text,
		JSON.stringify(diffs),
	]);
	const existing = store.getLedgerChangeCard(id);
	if (existing !== null) return existing;
	return store.insertLedgerChangeCard({
		id,
		storyId,
		source: "player",
		sourceNodeId: head.id,
		text,
		diffs,
		before,
		status: "pending",
		createdAt: options.createdAt ?? new Date().toISOString(),
		decidedAt: null,
	});
}

export interface ChangeCardDecisionOptions {
	/** 决定时间；缺省用当前时间。 */
	readonly decidedAt?: string;
}

/**
 * 批准变更卡：把 diffs 写成 `source` 为 `player` 的事实；玩家提出的卡片同时
 * 把同一段话作为纠正记入用户意志，结算冲突转来的卡片只写事实。只有待定卡
 * 可以批准，重复批准直接抛错。
 */
export async function approveLedgerChangeCard(
	store: StoryStore,
	cardId: string,
	options: ChangeCardDecisionOptions = {},
): Promise<LedgerChangeCard> {
	return store.uow.run(({ ledger, ledgerDiffs, nodes }) => {
		const card = requirePendingCard(ledger, cardId, "批准");
		const head = requireHead(nodes, card.storyId, "批准");
		const decidedAt = resolveDecidedAt(options);
		const writes: NewStateDiff[] = card.diffs.map((diff) =>
			cardDiffToFact(card, head.id, diff, `变更卡 ${card.id}`),
		);
		if (card.source === "player") {
			const willId = userWillStableId(card.text);
			if (!hasUserWill(ledgerDiffs, head.id, willId)) {
				const path = [USER_WILL_NAMESPACE, willId];
				const value = {
					kind: "correction",
					text: card.text,
					sourceNodeId: card.sourceNodeId,
					createdAt: decidedAt,
				};
				validateLedgerDiff({ path, op: "set", value, source: "player" });
				writes.push({
					storyId: card.storyId,
					nodeId: head.id,
					path,
					op: "set",
					value,
					source: "player",
					reason: `变更卡 ${card.id} 的玩家意志`,
				});
			}
		}
		if (writes.length > 0) ledgerDiffs.appendStateDiffs(writes);
		return ledger.updateLedgerChangeCardStatus(cardId, "approved", decidedAt);
	});
}

/** 拒绝变更卡：只改状态，不写台账。 */
export async function rejectLedgerChangeCard(
	store: StoryStore,
	cardId: string,
	options: ChangeCardDecisionOptions = {},
): Promise<LedgerChangeCard> {
	return store.uow.run(({ ledger }) => {
		requirePendingCard(ledger, cardId, "拒绝");
		return ledger.updateLedgerChangeCardStatus(
			cardId,
			"rejected",
			resolveDecidedAt(options),
		);
	});
}

/**
 * 回滚已批准的变更卡：按 before 追加反向 diff 恢复原值，原事实保留在
 * 变更历史里。已经回滚过的卡片不能再次回滚。
 */
export async function rollbackLedgerChangeCard(
	store: StoryStore,
	cardId: string,
	options: ChangeCardDecisionOptions = {},
): Promise<LedgerChangeCard> {
	return store.uow.run(({ ledger, ledgerDiffs, nodes }) => {
		const card = requireCard(ledger, cardId);
		if (card.status !== "approved") {
			throw new LedgerChangeCardError(
				"invalid_status",
				`变更卡 ${cardId} 的状态是 ${card.status}，只有已批准的卡片可以回滚`,
			);
		}
		const head = requireHead(nodes, card.storyId, "回滚");
		const writes: NewStateDiff[] = card.before.map((entry) => {
			const common = {
				storyId: card.storyId,
				nodeId: head.id,
				path: [...entry.path],
				source: "player",
				reason: `变更卡 ${card.id} 的回滚`,
			};
			if (!entry.existed) return { ...common, op: "delete" };
			validateLedgerDiff({
				path: entry.path,
				op: "set",
				value: entry.value,
				source: "player",
			});
			return { ...common, op: "set", value: entry.value };
		});
		if (writes.length > 0) ledgerDiffs.appendStateDiffs(writes);
		return ledger.updateLedgerChangeCardStatus(
			cardId,
			"rolled_back",
			resolveDecidedAt(options),
		);
	});
}

/** 读取一张变更卡；不存在时抛错。 */
export function requireCard(
	store: Pick<StoryStore, "getLedgerChangeCard">,
	cardId: string,
): LedgerChangeCard {
	const card = store.getLedgerChangeCard(cardId);
	if (card === null) {
		throw new LedgerChangeCardError("not_found", `变更卡不存在：${cardId}`);
	}
	return card;
}

function requirePendingCard(
	store: Pick<StoryStore, "getLedgerChangeCard">,
	cardId: string,
	action: string,
): LedgerChangeCard {
	const card = requireCard(store, cardId);
	if (card.status !== "pending") {
		throw new LedgerChangeCardError(
			"invalid_status",
			`变更卡 ${cardId} 的状态是 ${card.status}，只有待定卡可以${action}`,
		);
	}
	return card;
}

function requireHead(
	store: Pick<StoryStore, "getHead">,
	storyId: string,
	action: string,
) {
	const head = store.getHead(storyId);
	if (head === null) {
		throw new Error(`故事 ${storyId} 还没有楼层，不能${action}变更卡`);
	}
	return head;
}

function resolveDecidedAt(options: ChangeCardDecisionOptions): string {
	const decidedAt = options.decidedAt ?? new Date().toISOString();
	if (typeof decidedAt !== "string" || decidedAt.length === 0) {
		throw new Error("变更卡的决定时间必须是非空字符串");
	}
	return decidedAt;
}

function cardDiffToFact(
	card: LedgerChangeCard,
	nodeId: string,
	diff: LedgerChangeCardDiff,
	reason: string,
): NewStateDiff {
	assertLedgerChangeCardDiff(diff, `变更卡 ${card.id} 的修改`);
	const common = {
		storyId: card.storyId,
		nodeId,
		path: [...diff.path],
		source: "player",
		reason,
	};
	if (diff.op === "delete") return { ...common, op: "delete" };
	return { ...common, op: "set", value: diff.value };
}

function hasUserWill(
	store: Pick<StoryStore, "getStateSnapshot" | "getStateDiffsAlongPath">,
	nodeId: string,
	willId: string,
): boolean {
	const value = readLedger(store, nodeId, [USER_WILL_NAMESPACE]);
	return isJsonObject(value) && Object.hasOwn(value, willId);
}
