import {
	type JsonValue,
	normalizeEntityName,
	readEffectiveEdits,
	readMemorySecrets,
} from "@dramaticer/core";
import { HttpError } from "./http.js";
import { assertKnownKeys, fieldError } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** 处理 `POST /api/stories/:id/memory/knowledge`：就地切换知情、误解与锁定边界，经 player_edits 落盘。 */
export function saveKnowledgeEdit(
	options: ApiRouteOptions,
	storyId: string,
	body: Record<string, unknown>,
): void {
	assertKnownKeys(body, [
		"secretId",
		"who",
		"knows",
		"belief",
		"knowers",
		"locked",
		"reset",
	]);
	const secretId =
		typeof body.secretId === "string" ? body.secretId.trim() : "";
	if (!secretId) throw fieldError("secretId", "必须指明秘密条目 secretId");
	const store = options.store;
	const nodeId = store.getHead(storyId)?.id ?? null;
	if (body.reset === true) {
		store.savePlayerEdit({
			storyId,
			nodeId,
			kind: "secret",
			target: secretId,
			value: null,
			source: "restore",
		});
		return;
	}
	if (body.locked !== undefined && typeof body.locked !== "boolean") {
		throw fieldError("locked", "locked 必须是布尔值");
	}
	if (body.knows !== undefined && typeof body.knows !== "boolean") {
		throw fieldError("knows", "knows 必须是布尔值");
	}
	if (
		body.belief !== undefined &&
		body.belief !== null &&
		typeof body.belief !== "string"
	) {
		throw fieldError("belief", "belief 必须是字符串或 null");
	}
	const hasActorOp = body.knows !== undefined || body.belief !== undefined;
	const rawWho = typeof body.who === "string" ? body.who.trim() : "";
	if (hasActorOp && !rawWho) {
		throw fieldError("who", "修改知情或误解时必须提供角色名 who");
	}
	const current = readMemorySecrets(store, storyId, nodeId, {
		allEvents: true,
	}).find((item) => item.id === secretId);
	if (!current) {
		throw new HttpError(404, "not_found", `秘密记录不存在：${secretId}`);
	}
	const existingEdit = readEffectiveEdits(store, storyId, nodeId, "secret").get(
		secretId,
	);
	const identity = store.readEntityReferenceIndex(storyId);
	let nextKnowers = [...current.knowers];
	const nextBeliefs: Record<string, string> = { ...current.mistakenBeliefs };
	const delBelief = (actorRef: string) => {
		for (const k of Object.keys(nextBeliefs)) {
			if (identity.refersToSame(k, actorRef)) delete nextBeliefs[k];
		}
	};
	if (body.knowers !== undefined) {
		if (
			!Array.isArray(body.knowers) ||
			body.knowers.some((x) => typeof x !== "string" || !x.trim())
		) {
			throw fieldError("knowers", "knowers 必须是非空字符串数组");
		}
		const seen = new Set<string>();
		nextKnowers = [];
		for (const item of body.knowers as string[]) {
			const clean = item.trim();
			const norm = normalizeEntityName(clean);
			if (!norm || seen.has(norm)) continue;
			seen.add(norm);
			if (
				nextKnowers.some((existing) => identity.refersToSame(existing, clean))
			) {
				continue;
			}
			nextKnowers.push(clean);
			delBelief(clean);
		}
	}
	if (hasActorOp) {
		if (body.knows === true) {
			delBelief(rawWho);
			if (!nextKnowers.some((n) => identity.refersToSame(n, rawWho))) {
				nextKnowers.push(rawWho);
			}
		} else if (body.knows === false) {
			nextKnowers = nextKnowers.filter(
				(n) => !identity.refersToSame(n, rawWho),
			);
		}
		if (body.belief !== undefined) {
			delBelief(rawWho);
			const cleanBelief =
				typeof body.belief === "string" ? body.belief.trim() : "";
			if (cleanBelief) {
				nextKnowers = nextKnowers.filter(
					(n) => !identity.refersToSame(n, rawWho),
				);
				nextBeliefs[rawWho] = cleanBelief;
			}
		}
	}
	const value: JsonValue | null =
		hasActorOp || body.knowers !== undefined
			? ({
					text: current.text,
					knowers: nextKnowers,
					mistakenBeliefs: nextBeliefs,
					unlockWhen: current.unlockWhen,
					...(current.acquisition === undefined
						? {}
						: { acquisition: current.acquisition }),
				} as JsonValue)
			: (existingEdit?.value ?? null);
	store.savePlayerEdit({
		storyId,
		nodeId,
		kind: "secret",
		target: secretId,
		value,
		locked: typeof body.locked === "boolean" ? body.locked : true,
		disabled: existingEdit?.disabled ?? false,
	});
}
