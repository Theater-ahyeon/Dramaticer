// server 沙箱世界书与提示词注入桥接端点：故事设定副本读写（/lore）与提示词注入（/prompts）。
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type SandboxPromptInjectionInput,
	type StoryStore,
	isJsonObject,
	readLoreCopy,
	readLoreRevision,
	readStorySandboxPromptInjections,
	recordSandboxRejection,
	removeStorySandboxPromptInjections,
	upsertStorySandboxPromptInjections,
} from "@dramaticer/core";
import type {
	SandboxLoreEntryView,
	SandboxLoreMutateResult,
	SandboxLoreMutationItem,
	SandboxLoreView,
	SandboxPromptInjectRequest,
	SandboxPromptInjectionsView,
	SandboxPromptUninjectRequest,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import {
	boundedText,
	requireDeclaredRenderer,
	requireSandboxBridgeCapability,
} from "./routes-sandbox-policy.js";
import type { ApiRouteOptions } from "./routes.js";

export function buildSandboxLoreView(
	store: StoryStore,
	storyId: string,
): SandboxLoreView {
	const entries: SandboxLoreEntryView[] = readLoreCopy(store, storyId).map(
		(item) => ({
			id: item.entry.id,
			name: item.entry.name,
			content: item.entry.content,
			constant: item.entry.constant,
			keywords: item.entry.keywords,
			edited: item.edited,
			disabled: item.disabled,
			locked: item.locked,
		}),
	);
	return {
		storyId,
		loreRevision: readLoreRevision(store, storyId),
		entries,
	};
}

export async function handleSandboxLoreRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	if (method === "GET") {
		const view: SandboxLoreView = buildSandboxLoreView(options.store, storyId);
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["renderer", "entries"]);
	const renderer = boundedText(body.renderer, "renderer", 200);
	const declaredPolicy = requireDeclaredRenderer(options, storyId, renderer);
	requireSandboxBridgeCapability({
		store: options.store,
		storyId,
		renderer,
		capability: "writeLore",
		permissions: declaredPolicy.permissions,
		nodeId: options.store.getHead(storyId)?.id ?? null,
	});
	if (!Array.isArray(body.entries)) {
		throw fieldError("entries", "entries 必须是数组");
	}
	const items = parseLoreMutations(body.entries);
	const existingCopy = readLoreCopy(options.store, storyId);
	const byId = new Map(
		existingCopy.map((item) => [item.original.id, item] as const),
	);
	const headId = options.store.getHead(storyId)?.id ?? null;
	let updated = 0;
	let created = 0;
	const toInsert: {
		readonly id: string;
		readonly storyId: string;
		readonly name: string;
		readonly content: string;
		readonly constant: boolean;
		readonly keywords: readonly string[];
		readonly source: string;
	}[] = [];

	for (const item of items) {
		if (item.id !== undefined && byId.has(item.id)) {
			const existing = byId.get(item.id);
			if (existing === undefined) continue;
			if (existing.locked) {
				recordSandboxRejection(options.store, {
					storyId,
					nodeId: headId,
					renderer,
					kind: "bridge",
					target: "writeLore",
					reason: `设定条目「${existing.entry.name}」已被玩家锁定，沙箱不能覆盖`,
				});
				continue;
			}
			const nextName = item.name ?? existing.entry.name;
			const nextContent = item.content ?? existing.entry.content;
			const nextConstant = item.constant ?? existing.entry.constant;
			const nextKeywords = item.keywords ?? existing.entry.keywords;
			options.store.updateLoreEntry({
				storyId,
				id: existing.original.id,
				name: nextName,
				content: nextContent,
				constant: nextConstant,
				keywords: nextKeywords,
			});
			if (item.disabled !== undefined && item.disabled !== existing.disabled) {
				options.store.savePlayerEdit({
					storyId,
					nodeId: headId,
					kind: "lore",
					target: existing.original.id,
					value: {
						name: nextName,
						content: nextContent,
						constant: nextConstant,
						keywords: [...nextKeywords],
					},
					disabled: item.disabled,
					locked: false,
					source: "ai",
					note: `沙箱渲染器 ${renderer} 更新`,
				});
			}
			updated += 1;
		} else {
			const name = item.name?.trim() ?? "";
			const content = item.content?.trim() ?? "";
			if (name.length === 0 || content.length === 0) {
				throw fieldError("entries", "新增设定条目必须包含非空 name 与 content");
			}
			toInsert.push({
				id: item.id ?? `sandbox-lore-${randomUUID()}`,
				storyId,
				name,
				content,
				constant: item.constant ?? false,
				keywords: item.keywords ?? [],
				source: `sandbox:${renderer}`,
			});
		}
	}
	if (toInsert.length > 0) {
		created = options.store.insertLoreEntries(toInsert).length;
	}
	const afterLore = buildSandboxLoreView(options.store, storyId);
	const result: SandboxLoreMutateResult = {
		storyId,
		loreRevision: afterLore.loreRevision,
		updated,
		created,
		entries: afterLore.entries,
	};
	sendJson(res, 200, result);
}

export async function handleSandboxPromptsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	if (method === "GET") {
		const view: SandboxPromptInjectionsView = {
			storyId,
			injections: readStorySandboxPromptInjections(options.store, storyId),
		};
		sendJson(res, 200, view);
		return;
	}
	if (method === "POST") {
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["renderer", "prompts", "once"]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		requireDeclaredRenderer(options, storyId, renderer);
		if (!Array.isArray(body.prompts)) {
			throw fieldError("prompts", "prompts 必须是数组");
		}
		if (body.once !== undefined && typeof body.once !== "boolean") {
			throw fieldError("once", "once 必须是布尔值");
		}
		const parsedPrompts = parsePromptInjectionInputs(body.prompts);
		const reqBody: SandboxPromptInjectRequest = {
			renderer,
			prompts: parsedPrompts,
			...(body.once === undefined ? {} : { once: body.once }),
		};
		let injections: SandboxPromptInjectionsView["injections"];
		try {
			injections = upsertStorySandboxPromptInjections(
				options.store,
				storyId,
				reqBody.prompts,
				{ once: reqBody.once === true },
			);
		} catch (error) {
			throw toBadRequest(error, "prompts");
		}
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		const view: SandboxPromptInjectionsView = { storyId, injections };
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["DELETE"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["renderer", "ids"]);
	const renderer = boundedText(body.renderer, "renderer", 200);
	requireDeclaredRenderer(options, storyId, renderer);
	let ids: readonly string[] | undefined;
	if (body.ids !== undefined) {
		if (!Array.isArray(body.ids)) {
			throw fieldError("ids", "ids 必须是字符串数组");
		}
		ids = body.ids.map((item, idx) => {
			if (typeof item !== "string" || item.trim().length === 0) {
				throw fieldError(`ids[${idx}]`, "ids 的每项必须是非空字符串");
			}
			return item.trim();
		});
	}
	const reqBody: SandboxPromptUninjectRequest = {
		renderer,
		...(ids === undefined ? {} : { ids }),
	};
	const injections = removeStorySandboxPromptInjections(
		options.store,
		storyId,
		reqBody.ids,
	);
	await options.scopeManager?.disposeStory(storyId);
	await options.runtime?.disposeStory(storyId);
	const view: SandboxPromptInjectionsView = { storyId, injections };
	sendJson(res, 200, view);
}

function parsePromptInjectionInputs(
	raw: readonly unknown[],
): SandboxPromptInjectionInput[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`prompts[${index}]`, "每条注入项必须是对象");
		}
		const id = requireText(item.id, `prompts[${index}].id`);
		if (typeof item.content !== "string") {
			throw fieldError(`prompts[${index}].content`, "content 必须是字符串");
		}
		const position =
			item.position === undefined
				? undefined
				: item.position === "in_chat" ||
						item.position === "before_prompt" ||
						item.position === "after_prompt" ||
						item.position === "none"
					? item.position
					: (() => {
							throw fieldError(
								`prompts[${index}].position`,
								"position 只能是 in_chat、before_prompt、after_prompt 或 none",
							);
						})();
		const role =
			item.role === undefined
				? undefined
				: item.role === "system" ||
						item.role === "user" ||
						item.role === "assistant"
					? item.role
					: (() => {
							throw fieldError(
								`prompts[${index}].role`,
								"role 只能是 system、user 或 assistant",
							);
						})();
		if (item.depth !== undefined && typeof item.depth !== "number") {
			throw fieldError(`prompts[${index}].depth`, "depth 必须是数字");
		}
		if (item.order !== undefined && typeof item.order !== "number") {
			throw fieldError(`prompts[${index}].order`, "order 必须是数字");
		}
		if (item.ephemeral !== undefined && typeof item.ephemeral !== "boolean") {
			throw fieldError(`prompts[${index}].ephemeral`, "ephemeral 必须是布尔值");
		}
		if (item.shouldScan !== undefined && typeof item.shouldScan !== "boolean") {
			throw fieldError(
				`prompts[${index}].shouldScan`,
				"shouldScan 必须是布尔值",
			);
		}
		return {
			id,
			content: item.content,
			...(position === undefined ? {} : { position }),
			...(item.depth === undefined ? {} : { depth: item.depth }),
			...(role === undefined ? {} : { role }),
			...(item.order === undefined ? {} : { order: item.order }),
			...(item.ephemeral === undefined ? {} : { ephemeral: item.ephemeral }),
			...(item.shouldScan === undefined ? {} : { shouldScan: item.shouldScan }),
		};
	});
}

function parseLoreMutations(
	raw: readonly unknown[],
): SandboxLoreMutationItem[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`entries[${index}]`, "设定条目必须是对象");
		}
		if (item.id !== undefined && typeof item.id !== "string") {
			throw fieldError(`entries[${index}].id`, "id 必须是字符串");
		}
		if (item.name !== undefined && typeof item.name !== "string") {
			throw fieldError(`entries[${index}].name`, "name 必须是字符串");
		}
		if (item.content !== undefined && typeof item.content !== "string") {
			throw fieldError(`entries[${index}].content`, "content 必须是字符串");
		}
		if (item.constant !== undefined && typeof item.constant !== "boolean") {
			throw fieldError(`entries[${index}].constant`, "constant 必须是布尔值");
		}
		if (item.disabled !== undefined && typeof item.disabled !== "boolean") {
			throw fieldError(`entries[${index}].disabled`, "disabled 必须是布尔值");
		}
		let keywords: string[] | undefined;
		if (item.keywords !== undefined) {
			if (!Array.isArray(item.keywords)) {
				throw fieldError(`entries[${index}].keywords`, "keywords 必须是数组");
			}
			keywords = item.keywords.filter(
				(k): k is string => typeof k === "string",
			);
		}
		return {
			...(item.id !== undefined ? { id: item.id } : {}),
			...(item.name !== undefined ? { name: item.name } : {}),
			...(item.content !== undefined ? { content: item.content } : {}),
			...(item.constant !== undefined ? { constant: item.constant } : {}),
			...(keywords !== undefined ? { keywords } : {}),
			...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
		};
	});
}
