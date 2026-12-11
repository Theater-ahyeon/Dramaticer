// server 沙箱楼层桥接端点：楼层窗口视图与头楼 CAS 写回（严格遵守 I4 原文不可变）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type StoryStore,
	isJsonObject,
	readStoryGreetings,
	readStoryHiddenFloorIds,
	recordSandboxRejection,
	setStoryFloorHidden,
} from "@dramaticer/core";
import type {
	SandboxChatMessageView,
	SandboxFloorOperation,
	SandboxFloorsMutateResult,
	SandboxFloorsView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireMethod,
} from "./routes-common.js";
import {
	boundedText,
	requireDeclaredRenderer,
	requireSandboxBridgeCapability,
} from "./routes-sandbox-policy.js";
import type { ApiRouteOptions } from "./routes.js";

export function buildSandboxFloorsView(
	store: StoryStore,
	storyId: string,
	options: {
		readonly start?: number;
		readonly end?: number;
		readonly limit: number;
		readonly includeSwipes: boolean;
	},
): SandboxFloorsView {
	const path = store.getPathToHead(storyId);
	const headState = store.getHeadState(storyId);
	const hiddenSet = new Set(readStoryHiddenFloorIds(store, storyId));
	const allNodes = options.includeSwipes ? store.listStoryNodes(storyId) : [];
	const openingGreetings = readStoryGreetings(store, storyId);
	const total = path.length;
	const startIdx =
		options.start === undefined
			? Math.max(0, total - options.limit)
			: Math.max(0, options.start < 0 ? total + options.start : options.start);
	const endIdx =
		options.end === undefined
			? total - 1
			: Math.min(
					total - 1,
					options.end < 0 ? total + options.end : options.end,
				);
	const messages: SandboxChatMessageView[] = [];
	for (let i = startIdx; i <= endIdx; i += 1) {
		const node = path[i];
		if (node === undefined) continue;
		let swipeId = 0;
		let swipes: string[] | undefined;
		const isOpeningFloor =
			i === 0 &&
			node.parentId === null &&
			node.role === "assistant" &&
			openingGreetings.length > 0;
		if (isOpeningFloor) {
			const greetingIndex = openingGreetings.indexOf(node.raw);
			if (options.includeSwipes) {
				const greetingSet = new Set(openingGreetings);
				const extraSiblings = allNodes.filter(
					(n) =>
						n.parentId === null &&
						n.role === "assistant" &&
						!greetingSet.has(n.raw),
				);
				swipes = [...openingGreetings, ...extraSiblings.map((n) => n.raw)];
				if (greetingIndex >= 0) {
					swipeId = greetingIndex;
				} else {
					const extraIdx = extraSiblings.findIndex((n) => n.id === node.id);
					swipeId = extraIdx < 0 ? 0 : openingGreetings.length + extraIdx;
				}
			} else {
				swipeId = greetingIndex >= 0 ? greetingIndex : 0;
			}
		} else if (options.includeSwipes) {
			const siblings = allNodes.filter((n) => n.parentId === node.parentId);
			const idx = siblings.findIndex((n) => n.id === node.id);
			swipeId = idx < 0 ? 0 : idx;
			swipes = siblings.map((n) => n.raw);
		}
		messages.push({
			message_id: i,
			nodeId: node.id,
			role: node.role,
			name: node.role === "user" ? "你" : "角色",
			message: node.raw,
			is_hidden: hiddenSet.has(node.id),
			swipe_id: swipeId,
			...(swipes === undefined ? {} : { swipes }),
		});
	}
	return {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		totalFloors: total,
		messages,
	};
}

export async function handleSandboxFloorsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	if (method === "GET") {
		const startParam = url.searchParams.get("start");
		const endParam = url.searchParams.get("end");
		const limit = queryInteger(url, "limit", 1, 200) ?? 100;
		const includeSwipes = url.searchParams.get("includeSwipes") === "true";
		const start =
			startParam !== null && /^-?\d+$/.test(startParam)
				? Number(startParam)
				: undefined;
		const end =
			endParam !== null && /^-?\d+$/.test(endParam)
				? Number(endParam)
				: undefined;
		const view: SandboxFloorsView = buildSandboxFloorsView(
			options.store,
			storyId,
			{ start, end, limit, includeSwipes },
		);
		sendJson(res, 200, view);
		return;
	}
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"renderer",
		"expectedHeadId",
		"expectedRevision",
		"operations",
	]);
	const renderer = boundedText(body.renderer, "renderer", 200);
	const declaredPolicy = requireDeclaredRenderer(options, storyId, renderer);
	requireSandboxBridgeCapability({
		store: options.store,
		storyId,
		renderer,
		capability: "mutateFloors",
		permissions: declaredPolicy.permissions,
		nodeId: options.store.getHead(storyId)?.id ?? null,
	});
	if (!Array.isArray(body.operations) || body.operations.length === 0) {
		throw fieldError("operations", "operations 必须是非空数组");
	}
	const operations = parseFloorOperations(body.operations);
	const hasCas =
		body.expectedHeadId !== undefined || body.expectedRevision !== undefined;
	const headBefore = options.store.getHead(storyId);
	const headStateBefore = options.store.getHeadState(storyId);
	const initialCas = hasCas
		? {
				...(body.expectedHeadId !== undefined
					? { expectedHeadId: body.expectedHeadId as string | null }
					: {}),
				...(typeof body.expectedRevision === "number"
					? { expectedRevision: body.expectedRevision }
					: {}),
			}
		: {
				expectedHeadId: headBefore?.id ?? null,
				expectedRevision: headStateBefore.headRevision,
			};

	const createdNodeIds: string[] = [];
	const hiddenUpdates: {
		readonly nodeId: string;
		readonly hidden: boolean;
	}[] = [];

	// 先对非头楼层正文修改执行只读保护检查，拒绝时在事务外记录沙箱拒绝并返 403。
	const pathSnapshot = options.store.getPathToHead(storyId);
	for (const op of operations) {
		if (op.op === "set") {
			const target = pathSnapshot[op.message_id];
			if (target === undefined) {
				throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
			}
			const touchesContent =
				op.message !== undefined || op.swipe_id !== undefined;
			if (
				touchesContent &&
				(headBefore === null || target.id !== headBefore.id)
			) {
				const reason = "非头楼层原文只读，禁止通过沙箱修改历史楼层正文";
				recordSandboxRejection(options.store, {
					storyId,
					nodeId: target.id,
					renderer,
					kind: "bridge",
					target: "mutateFloors",
					reason,
				});
				throw new HttpError(403, "forbidden", reason);
			}
		}
	}

	const openingGreetings = readStoryGreetings(options.store, storyId);
	options.store.uow.run((ports) => {
		let cas = initialCas;
		let activeHead = ports.nodes.getHead(storyId);
		const storyNodes = [...ports.nodes.listStoryNodes(storyId)];
		for (const op of operations) {
			if (op.op === "set") {
				const path = ports.nodes.getPathToHead(storyId);
				const target = path[op.message_id];
				if (target === undefined) {
					throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
				}
				let activeNode = target;
				if (op.swipe_id !== undefined) {
					if (activeHead === null || activeNode.id !== activeHead.id) {
						throw new HttpError(
							403,
							"forbidden",
							"非头楼层原文只读，禁止通过沙箱切换历史楼层分支",
						);
					}
					const isOpeningFloor =
						op.message_id === 0 &&
						activeNode.parentId === null &&
						activeNode.role === "assistant" &&
						openingGreetings.length > 0;
					if (isOpeningFloor) {
						if (op.swipe_id >= 0 && op.swipe_id < openingGreetings.length) {
							const greetingRaw = openingGreetings[op.swipe_id] as string;
							const existing = storyNodes.find(
								(candidate) =>
									candidate.parentId === null &&
									candidate.role === "assistant" &&
									candidate.raw === greetingRaw,
							);
							if (existing !== undefined) {
								activeHead = ports.nodes.setHead(storyId, existing.id, cas);
								activeNode = activeHead;
							} else {
								// I4：不原地修改既有楼层原文，按需以不可变兄弟节点落地目标开场白。
								const created = ports.nodes.swipeNode(
									activeNode.id,
									greetingRaw,
									cas,
								);
								createdNodeIds.push(created.id);
								storyNodes.push(created);
								activeHead = created;
								activeNode = created;
							}
						} else {
							const greetingSet = new Set(openingGreetings);
							const extraSiblings = storyNodes.filter(
								(candidate) =>
									candidate.parentId === null &&
									candidate.role === "assistant" &&
									!greetingSet.has(candidate.raw),
							);
							const chosen =
								extraSiblings[op.swipe_id - openingGreetings.length];
							if (chosen === undefined) {
								throw fieldError(
									"operations",
									`楼层 ${op.message_id} 没有 swipe_id ${op.swipe_id}`,
								);
							}
							activeHead = ports.nodes.setHead(storyId, chosen.id, cas);
							activeNode = activeHead;
						}
					} else {
						const siblings = storyNodes.filter(
							(candidate) => candidate.parentId === activeNode.parentId,
						);
						const chosen = siblings[op.swipe_id];
						if (chosen === undefined) {
							throw fieldError(
								"operations",
								`楼层 ${op.message_id} 没有 swipe_id ${op.swipe_id}`,
							);
						}
						activeHead = ports.nodes.setHead(storyId, chosen.id, cas);
						activeNode = activeHead;
					}
					cas = {
						expectedHeadId: activeHead.id,
						expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
					};
				}
				if (op.message !== undefined && op.message !== activeNode.raw) {
					if (activeHead === null || activeNode.id !== activeHead.id) {
						throw new HttpError(
							403,
							"forbidden",
							"非头楼层原文只读，禁止通过沙箱修改历史楼层正文",
						);
					}
					if (op.message.length === 0) {
						throw fieldError("operations", "楼层正文不能为空");
					}
					const created = ports.nodes.swipeNode(activeNode.id, op.message, cas);
					createdNodeIds.push(created.id);
					activeHead = created;
					activeNode = created;
					cas = {
						expectedHeadId: created.id,
						expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
					};
				}
				if (op.is_hidden !== undefined) {
					hiddenUpdates.push({ nodeId: activeNode.id, hidden: op.is_hidden });
				}
			} else if (op.op === "delete") {
				const path = ports.nodes.getPathToHead(storyId);
				const target = path[op.message_id];
				if (target === undefined) {
					throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
				}
				// I4：绝不删改 nodes.raw；分支模式仅在头楼存在父节点时切回父节点，并标记隐藏。
				if (
					op.mode === "branch" &&
					activeHead !== null &&
					target.id === activeHead.id &&
					target.parentId !== null
				) {
					activeHead = ports.nodes.setHead(storyId, target.parentId, cas);
					cas = {
						expectedHeadId: activeHead.id,
						expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
					};
				}
				hiddenUpdates.push({ nodeId: target.id, hidden: true });
			} else {
				if (op.message.length === 0) {
					throw fieldError("operations", "新建楼层正文不能为空");
				}
				const created = ports.nodes.appendNode({
					storyId,
					parentId: activeHead?.id ?? null,
					role: op.role,
					raw: op.message,
					cas,
					moveHead: true,
				});
				createdNodeIds.push(created.id);
				activeHead = created;
				cas = {
					expectedHeadId: created.id,
					expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
				};
			}
		}
	});

	const hiddenChangedNodeIds: string[] = [];
	for (const item of hiddenUpdates) {
		setStoryFloorHidden(options.store, storyId, item.nodeId, item.hidden);
		hiddenChangedNodeIds.push(item.nodeId);
	}
	const afterView = buildSandboxFloorsView(options.store, storyId, {
		limit: 100,
		includeSwipes: false,
	});
	const result: SandboxFloorsMutateResult = {
		storyId,
		headNodeId: afterView.headNodeId,
		headRevision: afterView.headRevision,
		createdNodeIds,
		hiddenChangedNodeIds,
		messages: afterView.messages,
	};
	sendJson(res, 200, result);
}

function parseFloorOperations(
	raw: readonly unknown[],
): SandboxFloorOperation[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`operations[${index}]`, "每条楼层操作必须是对象");
		}
		const op = item.op;
		if (op === "set") {
			if (
				typeof item.message_id !== "number" ||
				!Number.isInteger(item.message_id) ||
				item.message_id < 0
			) {
				throw fieldError(
					`operations[${index}].message_id`,
					"message_id 必须是非负整数",
				);
			}
			if (item.message !== undefined && typeof item.message !== "string") {
				throw fieldError(
					`operations[${index}].message`,
					"message 必须是字符串",
				);
			}
			if (item.is_hidden !== undefined && typeof item.is_hidden !== "boolean") {
				throw fieldError(
					`operations[${index}].is_hidden`,
					"is_hidden 必须是布尔值",
				);
			}
			if (
				item.swipe_id !== undefined &&
				(typeof item.swipe_id !== "number" ||
					!Number.isInteger(item.swipe_id) ||
					item.swipe_id < 0)
			) {
				throw fieldError(
					`operations[${index}].swipe_id`,
					"swipe_id 必须是非负整数",
				);
			}
			return {
				op: "set",
				message_id: item.message_id,
				...(item.message !== undefined ? { message: item.message } : {}),
				...(item.is_hidden !== undefined ? { is_hidden: item.is_hidden } : {}),
				...(item.swipe_id !== undefined ? { swipe_id: item.swipe_id } : {}),
			};
		}
		if (op === "create") {
			const role = item.role ?? "assistant";
			if (role !== "user" && role !== "assistant" && role !== "system") {
				throw fieldError(
					`operations[${index}].role`,
					"role 只能是 user、assistant 或 system",
				);
			}
			if (typeof item.message !== "string" || item.message.length === 0) {
				throw fieldError(
					`operations[${index}].message`,
					"message 必须是非空字符串",
				);
			}
			return { op: "create", role, message: item.message };
		}
		if (op === "delete") {
			if (
				typeof item.message_id !== "number" ||
				!Number.isInteger(item.message_id) ||
				item.message_id < 0
			) {
				throw fieldError(
					`operations[${index}].message_id`,
					"message_id 必须是非负整数",
				);
			}
			if (
				item.mode !== undefined &&
				item.mode !== "hide" &&
				item.mode !== "branch"
			) {
				throw fieldError(
					`operations[${index}].mode`,
					"mode 只能是 hide 或 branch",
				);
			}
			return {
				op: "delete",
				message_id: item.message_id,
				...(item.mode !== undefined ? { mode: item.mode } : {}),
			};
		}
		throw fieldError(
			`operations[${index}].op`,
			"op 只能是 set、create 或 delete",
		);
	});
}
