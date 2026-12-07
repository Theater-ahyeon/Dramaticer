// server 路由子模块：设定副本（lore-copy）查看、修改、恢复、命中预览与编辑历史。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	createTokenEstimator,
	loreEntryMatchScore,
	normalizeEntityName,
	readEditHistory,
	readLoreCopy,
	readStoryFeatureState,
	resolveLoreInjectionRole,
} from "@dramaticer/core";
import type {
	LoreEditHistoryView,
	StoryLoreCopyEntryView,
	StoryLoreCopyView,
	StoryLorePreviewView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** `/api/stories/:id/lore-copy` 及其子路径（restore、单项编辑、preview、history）。 */
export async function handleLoreCopyRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const [, , third, fourth, fifth] = parts;
	if (third !== "lore-copy") return false;

	const store = options.store;
	const head = () => store.getHead(storyId)?.id ?? null;

	requireStory(store, storyId);
	if (parts.length === 3) {
		requireMethod(method, ["GET"]);
		sendJson(res, 200, loreCopyView(options, storyId));
		return true;
	}
	if (fourth === "restore" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		for (const item of readLoreCopy(store, storyId)) {
			if (!item.edited && !item.disabled) continue;
			store.savePlayerEdit({
				storyId,
				nodeId: head(),
				kind: "lore",
				target: item.original.id,
				value: null,
				source: "restore",
				note: "恢复原卡",
			});
		}
		sendJson(res, 200, loreCopyView(options, storyId));
		return true;
	}
	if (fourth !== undefined && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		const current = readLoreCopy(store, storyId).find(
			(item) => item.original.id === fourth,
		);
		if (current === undefined) {
			throw new HttpError(404, "not_found", `设定条目不存在：${fourth}`);
		}
		if (body.restore === true) {
			store.savePlayerEdit({
				storyId,
				nodeId: head(),
				kind: "lore",
				target: fourth,
				value: null,
				source: "restore",
				note: "恢复原卡",
			});
		} else {
			const content =
				typeof body.content === "string" ? body.content : current.entry.content;
			if (content.trim().length === 0) {
				throw fieldError("content", "条目内容不能为空；不想用它可以停用");
			}
			store.savePlayerEdit({
				storyId,
				nodeId: head(),
				kind: "lore",
				target: fourth,
				value: {
					name: typeof body.name === "string" ? body.name : current.entry.name,
					content,
					constant:
						typeof body.constant === "boolean"
							? body.constant
							: current.entry.constant,
					keywords: Array.isArray(body.keywords)
						? body.keywords.filter(
								(item): item is string => typeof item === "string",
							)
						: [...current.entry.keywords],
				},
				locked: true,
				disabled:
					typeof body.disabled === "boolean" ? body.disabled : current.disabled,
			});
		}
		sendJson(res, 200, loreCopyView(options, storyId));
		return true;
	}
	if (fourth !== undefined && fifth === "preview" && parts.length === 5) {
		requireMethod(method, ["GET"]);
		sendJson(res, 200, lorePreview(options, storyId, fourth));
		return true;
	}
	if (fourth !== undefined && fifth === "history" && parts.length === 5) {
		requireMethod(method, ["GET"]);
		const historyView: LoreEditHistoryView = {
			edits: readEditHistory(store, storyId, null, "lore", fourth),
		};
		sendJson(res, 200, historyView);
		return true;
	}
	return false;
}

function loreCopyView(
	options: ApiRouteOptions,
	storyId: string,
): StoryLoreCopyView {
	const store = options.store;
	const estimate = createTokenEstimator();
	const audit = new Map(
		store
			.listImportAuditEntries(storyId)
			.map((entry) => [entry.source, entry] as const),
	);
	const copy = readLoreCopy(store, storyId);
	let before = 0;
	let after = 0;
	const kinds = new Map<StoryLoreCopyEntryView["kind"], number>();
	const entries = copy.map((item) => {
		const tokens = estimate(item.entry.content);
		const record = audit.get(item.original.source);
		const kind: StoryLoreCopyEntryView["kind"] = record?.kind ?? "unknown";
		kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
		if (item.original.constant) before += estimate(item.original.content);
		// 优化后每轮固定带入的只剩常识类的常驻条目；其余按用法分流。
		if (
			!item.disabled &&
			item.entry.constant &&
			record?.memory !== true &&
			(kind === "common" || kind === "unknown" || kind === "rule")
		) {
			after += tokens;
		}
		return {
			id: item.original.id,
			source: item.original.source,
			name: item.entry.name,
			content: item.entry.content,
			constant: item.entry.constant,
			keywords: item.entry.keywords,
			kind,
			tokens,
			edited: item.edited,
			disabled: item.disabled,
			locked: item.locked,
			// 插件残留转成初始记忆后不再常驻，只在命中时按记忆带入。
			memory: record?.memory === true,
		};
	});
	const settings = store.getStorySettings(storyId);
	return {
		storyId,
		cardName: settings.cardName ?? null,
		importMode: settings.importMode,
		entries,
		kinds: [...kinds.entries()].map(([kind, count]) => ({ kind, count })),
		fixedTokens: {
			before,
			after: settings.importMode === "raw" ? before : after,
		},
	};
}

/** 「现在会不会带上」：按当前场面检查一条设定这一轮是否会进上下文。 */
function lorePreview(
	options: ApiRouteOptions,
	storyId: string,
	entryId: string,
): StoryLorePreviewView {
	const store = options.store;
	const item = readLoreCopy(store, storyId).find(
		(candidate) => candidate.original.id === entryId,
	);
	if (item === undefined) {
		throw new HttpError(404, "not_found", `设定条目不存在：${entryId}`);
	}
	const rule = store
		.listImportAuditInjectionRules(storyId)
		.find((entry) => entry.source === item.original.source);
	const kind = rule?.kind ?? "unknown";
	const role = resolveLoreInjectionRole(
		item.entry,
		store.getStorySettings(storyId).importMode,
		rule,
		{ style: readStoryFeatureState(store, storyId).values.style === true },
	);
	let entityAliases: readonly string[] = [];
	if (item.entry.entityId !== null) {
		const entity = store.getEntity(item.entry.entityId);
		if (entity === null) {
			throw new Error(
				`世界书条目 ${item.entry.id} 关联的实体不存在：${item.entry.entityId}`,
			);
		}
		entityAliases = entity.aliases;
	}
	const head = store.getHead(storyId);
	const recent =
		head === null
			? ""
			: store
					.getPathToNode(head.id)
					.slice(-4)
					.map((node) => node.raw)
					.join("\n");
	const score = loreEntryMatchScore(
		item.entry,
		normalizeEntityName(recent),
		entityAliases,
	);
	const baseHit = role.base !== null;
	const matchedHit = role.matched && score > 0;
	const hit = !item.disabled && (baseHit || matchedHit);
	const condition = item.disabled
		? "已停用，不会带上"
		: role.base === "full"
			? "每一轮都带"
			: role.base === "index"
				? "每一轮带标题与关键词；提到时带全文"
				: role.matched
					? "提到关键词或关联人物时带上"
					: "这个类型不进入每轮上下文";
	let reason: string;
	if (item.disabled) reason = "这一条已停用，不会带上";
	else if (role.base === "full") reason = "每轮固定带入的条目，这一轮会带上";
	else if (role.base === "index") {
		reason = "每轮带入标题与关键词，这一轮会带上";
	} else if (matchedHit) {
		reason = "最近几楼提到了它的关键词或关联人物，这一轮会带上";
	} else if (!role.matched) {
		reason = "这个类型不进入每轮上下文，不会带上";
	} else {
		reason =
			item.entry.keywords.length === 0
				? "没有关键词，最近几楼也没有提到关联人物"
				: `最近几楼没有提到：${item.entry.keywords.slice(0, 6).join("、")}`;
	}
	return {
		id: entryId,
		kind,
		constant: item.entry.constant,
		keywords: item.entry.keywords,
		condition,
		hit,
		reason,
	};
}
