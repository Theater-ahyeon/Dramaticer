// server 路由：0-LLM 记忆深化投影（知情、事证、关系演变、结构对照），统一在只读事务作用域内执行。
import type { ServerResponse } from "node:http";
import {
	readEvidenceView,
	readKnowledgeView,
	readRelationHistory,
	readStructuralCompare,
} from "@dramaticer/core";
import type {
	EvidenceView,
	KnowledgeView,
	RelationHistoryView,
	StructuralCompareView,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	fieldError,
	requireMethod,
	requireStory,
	requireStoryNode,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** 处理 `GET /api/stories/:id/{knowledge|evidence|relations|compare}`；返回 true 表示已处理。 */
export function handleMemoryViewsRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): boolean {
	const [, , third] = parts;
	if (
		third !== "knowledge" &&
		third !== "evidence" &&
		third !== "relations" &&
		third !== "compare"
	) {
		return false;
	}
	if (parts.length !== 3) {
		throw fieldError(third, `没有这个接口：${parts.join("/")}`);
	}
	requireMethod(method, ["GET"]);
	requireStory(options.store, storyId);

	if (third === "knowledge") {
		const node = url.searchParams.get("node");
		if (node !== null) requireStoryNode(options.store, storyId, node);
		const view: KnowledgeView = options.store.withReadScope(() =>
			readKnowledgeView(
				options.store,
				storyId,
				node,
				url.searchParams.get("who"),
			),
		);
		sendJson(res, 200, view);
		return true;
	}

	if (third === "evidence") {
		const node = url.searchParams.get("node");
		if (node !== null) requireStoryNode(options.store, storyId, node);
		const view: EvidenceView = options.store.withReadScope(() =>
			readEvidenceView(
				options.store,
				storyId,
				node,
				url.searchParams.get("target"),
			),
		);
		sendJson(res, 200, view);
		return true;
	}

	if (third === "relations") {
		const node = url.searchParams.get("node");
		if (node !== null) requireStoryNode(options.store, storyId, node);
		const from = url.searchParams.get("from");
		const to = url.searchParams.get("to");
		const view: RelationHistoryView = options.store.withReadScope(() =>
			readRelationHistory(
				options.store,
				storyId,
				node,
				from !== null && to !== null ? { from, to } : null,
			),
		);
		sendJson(res, 200, view);
		return true;
	}

	const a = url.searchParams.get("a");
	const b = url.searchParams.get("b");
	if (a === null || b === null) {
		throw fieldError("compare", "必须同时给出 a 与 b 两个楼层 id");
	}
	const view: StructuralCompareView = options.store.withReadScope(() =>
		readStructuralCompare(options.store, storyId, a, b),
	);
	sendJson(res, 200, view);
	return true;
}
