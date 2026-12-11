// server 路由：一等中性资产库（角色档案、设定库、文本变换、快捷指令、扩展人设、媒体块上传）。
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type CharacterProfileFormat,
	type JsonValue,
	type LoreLibraryEntry,
	type MediaBlobKind,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type {
	CharacterProfileDto,
	CharacterProfileListResponse,
	DeleteCharacterProfileResponse,
	DeleteLoreLibraryLinkResponse,
	LoreLibraryDto,
	LoreLibraryLinksResponse,
	LoreLibraryListResponse,
	MediaBlobUploadResponse,
	QuickReplyItemDto,
	QuickReplyScope,
	QuickReplySetDto,
	QuickReplySetListResponse,
	StartStoryFromProfileResponse,
	TextTransformDto,
	TextTransformListResponse,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireMethod,
	requireRawText,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import {
	applyResolvedStoryPreset,
	resolveRequestedPreset,
} from "./routes-presets.js";
import { toStoryView } from "./routes-stories-views.js";
import type { ApiRouteOptions } from "./routes.js";

const QR_KEY = "quick_reply_sets";
const MAX_MEDIA = 10 * 1024 * 1024;
const sp = (s: string) => s.split(" ");
const MIME_ALLOW = new Set(
	"image/png image/jpeg image/webp image/gif image/avif audio/mpeg audio/ogg audio/wav audio/webm font/woff2 font/ttf font/otf application/json application/zip".split(
		" ",
	),
);
const QR_SCOPES: readonly QuickReplyScope[] = ["global", "profile", "story"];

type CrudView = Parameters<typeof sendCrudJson>[2];

interface CrudSpec {
	readonly label: string;
	readonly keys: readonly string[];
	readonly list: () => CrudView;
	readonly create: (b: Record<string, unknown>) => CrudView;
	readonly get: (id: string) => CrudView | null;
	readonly update: (id: string, b: Record<string, unknown>) => CrudView;
	readonly remove: (id: string) => boolean;
}

const normMime = (s: string) => s.split(";")[0]?.trim().toLowerCase() ?? "";
const optNull = (v: unknown, p: string) => {
	if (v === undefined || v === null) return v;
	if (typeof v !== "string") throw fieldError(p, "需为字符串");
	return v.trim() || null;
};
const optStr = (v: unknown, p: string) => {
	if (v === undefined || typeof v === "string") return v;
	throw fieldError(p, "需为字符串");
};
const optBool = (v: unknown, p: string) => {
	if (v === undefined || typeof v === "boolean") return v;
	throw fieldError(p, "需为布尔值");
};
const optInt = (v: unknown, p: string) => {
	if (v === undefined || (typeof v === "number" && Number.isInteger(v)))
		return v;
	throw fieldError(p, "需为整数");
};

function assertSafeRegex(pat: string): void {
	if (pat.length > 2_000) throw fieldError("findRegex", "表达式超长");
	try {
		new RegExp(pat);
	} catch (e) {
		throw fieldError("findRegex", `语法错：${String(e)}`);
	}
	const re =
		/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]|\\[1-9](?:[^()\\]|\\.)*\)[+*{]|(?:\.\*|\.\+){3,}/;
	if (re.test(pat)) throw fieldError("findRegex", "表达式存在潜在 ReDoS 风险");
}
function readQr(s: StoryStore): QuickReplySetDto[] {
	const r = s.getAppValue(QR_KEY);
	return Array.isArray(r) ? r.filter(isJsonObject).map((i) => makeQr(i)) : [];
}

function makeQr(
	b: Record<string, unknown>,
	prev?: QuickReplySetDto,
): QuickReplySetDto {
	const now = new Date().toISOString();
	const sc = b.scope === undefined ? (prev?.scope ?? "global") : b.scope;
	if (typeof sc !== "string" || !QR_SCOPES.includes(sc as QuickReplyScope))
		throw fieldError("scope", "scope 不合法");
	let items: readonly QuickReplyItemDto[] = prev?.items ?? [];
	if (b.items !== undefined) {
		if (!Array.isArray(b.items)) throw fieldError("items", "items 需为数组");
		const allow = sp("id label message title preventAutoExecute order");
		items = b.items.map((it, i) => {
			if (!isJsonObject(it)) throw fieldError("items", "条目需为对象");
			assertKnownKeys(it as Record<string, unknown>, allow, `items[${i}]`);
			const message = optStr(it.message, "message");
			if (message === undefined) throw fieldError("message", "必填");
			const title = optStr(it.title, "title");
			const pa = optBool(it.preventAutoExecute, "preventAutoExecute");
			const item: QuickReplyItemDto = {
				id: it.id === undefined ? randomUUID() : requireText(it.id, "id"),
				label: requireText(it.label, "label"),
				message,
				order: optInt(it.order, "order") ?? i,
				...(title !== undefined ? { title } : {}),
				...(pa !== undefined ? { preventAutoExecute: pa } : {}),
			};
			return item;
		});
	}
	const id =
		prev?.id ?? (b.id === undefined ? randomUUID() : requireText(b.id, "id"));
	const name =
		b.name === undefined && prev ? prev.name : requireText(b.name, "name");
	const sid =
		b.scopeId === undefined ? prev?.scopeId : optNull(b.scopeId, "scopeId");
	return {
		id,
		name,
		scope: sc as QuickReplyScope,
		scopeId: sid ?? null,
		description:
			optStr(b.description, "description") ?? prev?.description ?? "",
		enabled: optBool(b.enabled, "enabled") ?? prev?.enabled ?? true,
		items,
		createdAt:
			prev?.createdAt ?? (typeof b.createdAt === "string" ? b.createdAt : now),
		updatedAt:
			prev === undefined && typeof b.updatedAt === "string" ? b.updatedAt : now,
	};
}

function pickPatch(
	b: Record<string, unknown>,
	nulls: readonly string[],
	keepId = false,
) {
	const out: Record<string, unknown> = {};
	const ns = new Set(nulls);
	for (const [k, v] of Object.entries(b)) {
		if (v === undefined || (!keepId && k === "id")) continue;
		out[k] = ns.has(k) ? optNull(v, k) : k === "name" ? requireText(v, k) : v;
	}
	return out;
}

function sendCrudJson(
	res: ServerResponse,
	status: number,
	body:
		| CharacterProfileDto
		| CharacterProfileListResponse
		| LoreLibraryDto
		| LoreLibraryListResponse
		| TextTransformDto
		| TextTransformListResponse
		| QuickReplySetDto
		| QuickReplySetListResponse,
): void {
	sendJson(res, status, body);
}

async function runCrud(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	opts: ApiRouteOptions,
	parts: readonly string[],
	spec: CrudSpec,
): Promise<void> {
	if (parts.length === 2) {
		requireMethod(method, ["GET", "POST"]);
		if (method === "GET") return sendCrudJson(res, 200, spec.list());
		const b = await readObjectBody(req, opts.maxJsonBodyBytes);
		assertKnownKeys(b, ["id", ...spec.keys]);
		try {
			return sendCrudJson(res, 201, spec.create(b));
		} catch (e) {
			throw toBadRequest(e, "body");
		}
	}
	const id = parts[2];
	if (parts.length !== 3 || !id)
		throw new HttpError(404, "not_found", "无此接口");
	requireMethod(method, ["GET", "PATCH", "PUT", "DELETE"]);
	const cur = spec.get(id);
	if (!cur) throw new HttpError(404, "not_found", `${spec.label}不存在`);
	if (method === "GET") return sendCrudJson(res, 200, cur);
	if (method === "DELETE") {
		spec.remove(id);
		const del: DeleteCharacterProfileResponse = { deleted: true };
		return sendJson(res, 200, del);
	}
	const b = await readObjectBody(req, opts.maxJsonBodyBytes);
	assertKnownKeys(b, spec.keys);
	try {
		sendCrudJson(res, 200, spec.update(id, b));
	} catch (e) {
		throw toBadRequest(e, "body");
	}
}

async function uploadMedia(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	opts: ApiRouteOptions,
): Promise<void> {
	const ct = normMime(req.headers["content-type"] ?? "");
	let buf: Buffer;
	let rawMime = ct;
	let kind = (url.searchParams.get("kind")?.trim() ||
		"attachment") as MediaBlobKind;
	let filename = url.searchParams.get("filename")?.trim() || undefined;
	if (!ct || ct === "application/json") {
		const b = await readObjectBody(
			req,
			Math.max(opts.maxJsonBodyBytes, 15 * 1024 * 1024),
		);
		assertKnownKeys(b, sp("contentBase64 mimeType kind filename"));
		const b64 = requireText(b.contentBase64, "contentBase64")
			.replace(/^data:[^;]+;base64,/i, "")
			.trim();
		buf = Buffer.from(b64, "base64");
		rawMime = requireText(b.mimeType, "mimeType");
		kind = requireText(b.kind, "kind") as MediaBlobKind;
		filename =
			b.filename === undefined
				? undefined
				: requireText(b.filename, "filename");
	} else {
		const chunks: Buffer[] = [];
		let sz = 0;
		for await (const c of req) {
			const x = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
			sz += x.length;
			if (sz <= MAX_MEDIA) chunks.push(x);
		}
		if (sz > MAX_MEDIA)
			throw new HttpError(413, "payload_too_large", "媒体过大");
		buf = Buffer.concat(chunks);
	}
	const mimeType = normMime(rawMime);
	if (!MIME_ALLOW.has(mimeType))
		throw fieldError("mimeType", `不支持的类型：${mimeType}`);
	if (!buf.length) throw fieldError("body", "内容不能为空");
	if (buf.length > MAX_MEDIA)
		throw new HttpError(413, "payload_too_large", "媒体过大");
	try {
		const blob = opts.store.putMediaBlob({
			content: new Uint8Array(buf),
			mimeType,
			kind,
			...(filename ? { filename } : {}),
		});
		sendJson(res, 201, {
			blob,
			url: `/api/media/blobs/${encodeURIComponent(blob.id)}`,
		} satisfies MediaBlobUploadResponse);
	} catch (e) {
		throw toBadRequest(e, "body");
	}
}

async function handleLoreLinks(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	opts: ApiRouteOptions,
	sid: string,
	lidParam: string | undefined,
): Promise<void> {
	const { store } = opts;
	requireStory(store, sid);
	const sendLinks = () =>
		sendJson(res, 200, {
			storyId: sid,
			links: store.listLoreLibraryLinks(sid),
		} satisfies LoreLibraryLinksResponse);
	if (method === "GET" && !lidParam) return sendLinks();
	if (method === "PUT" && !lidParam) {
		const b = await readObjectBody(req, opts.maxJsonBodyBytes);
		const batch = Array.isArray(b.links);
		if (batch) assertKnownKeys(b, ["links"]);
		const rawList = batch ? (b.links as unknown[]) : [b];
		const items = rawList.map((raw) => {
			if (!isJsonObject(raw)) throw fieldError("links", "条目需为对象");
			assertKnownKeys(
				raw as Record<string, unknown>,
				sp("libraryId enabled priority"),
			);
			return {
				libraryId: requireText(raw.libraryId, "libraryId"),
				enabled: optBool(raw.enabled, "enabled") ?? true,
				priority: optInt(raw.priority, "priority") ?? 0,
			};
		});
		const now = new Date().toISOString();
		try {
			store.uow.run(() => {
				if (batch) {
					const keep = new Set(items.map((i) => i.libraryId));
					for (const l of store.listLoreLibraryLinks(sid)) {
						if (!keep.has(l.libraryId))
							store.removeLoreLibraryLink(sid, l.libraryId);
					}
				}
				for (const i of items)
					store.setLoreLibraryLink({ storyId: sid, ...i, updatedAt: now });
			});
		} catch (e) {
			throw toBadRequest(e, "links");
		}
		return sendLinks();
	}
	if (method === "DELETE") {
		let lid = lidParam ?? url.searchParams.get("libraryId");
		if (!lid) {
			const raw = await readOptionalJsonBody(req, opts.maxJsonBodyBytes);
			if (isJsonObject(raw)) {
				assertKnownKeys(raw as Record<string, unknown>, ["libraryId"]);
				lid = requireText(raw.libraryId, "libraryId");
			}
		}
		if (!lid?.trim()) throw fieldError("libraryId", "缺少 libraryId");
		const del: DeleteLoreLibraryLinkResponse = {
			deleted: store.removeLoreLibraryLink(sid, lid.trim()),
		};
		return sendJson(res, 200, del);
	}
	throw new HttpError(405, "bad_request", `不支持的方法：${method}`);
}

async function startStory(
	req: IncomingMessage,
	res: ServerResponse,
	opts: ApiRouteOptions,
	pid: string,
): Promise<void> {
	const { store } = opts;
	const profile = store.getCharacterProfile(pid);
	if (!profile) throw new HttpError(404, "not_found", "角色档案不存在");
	const raw = await readOptionalJsonBody(req, opts.maxJsonBodyBytes);
	if (raw !== null && !isJsonObject(raw)) throw fieldError("body", "需为对象");
	const b = (raw ?? {}) as Record<string, unknown>;
	assertKnownKeys(b, sp("title personaId presetLibraryId applyDefaultPreset"));
	const title =
		b.title === undefined ? profile.name : requireText(b.title, "title");
	const { personaText } = resolveRequestedPersona(store, b);
	const preset = resolveRequestedPreset(opts, b);
	let firstMes: string | null = null;
	try {
		const p: unknown = JSON.parse(profile.payloadJson);
		const t = isJsonObject(p) ? (p.firstMes ?? p.first_mes) : null;
		if (typeof t === "string" && t.trim()) firstMes = t;
	} catch {}
	const story = store.uow.run(() => {
		const s = store.createStory({ title });
		store.updateStoryCardId(s.id, profile.id);
		if (firstMes) {
			const n = store.appendNode({
				storyId: s.id,
				parentId: null,
				role: "assistant",
				raw: firstMes,
			});
			store.setHead(s.id, n.id);
		}
		if (personaText) store.updateStorySettings(s.id, { persona: personaText });
		applyResolvedStoryPreset(opts, s.id, preset);
		return s;
	});
	sendJson(res, 201, {
		story: toStoryView(story, store),
		profileId: profile.id,
	} satisfies StartStoryFromProfileResponse);
}

function getSpec(store: StoryStore, url: URL, kind: string): CrudSpec | null {
	const gp = (k: string) => url.searchParams.get(k);
	const q = gp("search")?.trim().toLowerCase() ?? "";
	if (kind === "profiles") {
		const pNulls = sp("avatarMediaId sourceBlobId folder");
		return {
			label: "角色档案",
			keys: sp(
				"name avatarMediaId sourceBlobId format payloadJson ext tags folder favorite creatorNotes",
			),
			list: () => {
				const tag = gp("tag")?.trim();
				const fol = gp("folder");
				const fav = gp("favorite");
				const all = store.listCharacterProfiles().filter((p) => {
					const okQ =
						!q ||
						`${p.name} ${p.creatorNotes} ${p.tags.join(" ")}`
							.toLowerCase()
							.includes(q);
					const okF =
						fav === "true" || fav === "false"
							? p.favorite === (fav === "true")
							: true;
					return (
						okQ &&
						(!tag || p.tags.includes(tag)) &&
						(fol === null || (p.folder ?? "") === fol) &&
						okF
					);
				});
				const off = queryInteger(url, "offset", 0, 100_000) ?? 0;
				const lim = queryInteger(url, "limit", 1, 500) ?? all.length;
				return { profiles: all.slice(off, off + lim), total: all.length };
			},
			create: (b) =>
				store.createCharacterProfile({
					...(pickPatch(b, pNulls, true) as {
						format?: CharacterProfileFormat;
					}),
					name: requireText(b.name, "name"),
					payloadJson:
						b.payloadJson === undefined
							? "{}"
							: requireRawText(b.payloadJson, "payloadJson"),
				}),
			get: (id) => store.getCharacterProfile(id),
			update: (id, b) => store.updateCharacterProfile(id, pickPatch(b, pNulls)),
			remove: (id) => store.deleteCharacterProfile(id),
		};
	}
	if (kind === "lore-libraries") {
		return {
			label: "设定库",
			keys: sp("name description entries ext"),
			list: () => ({
				libraries: store
					.listLoreLibraries()
					.filter(
						(l) => !q || `${l.name} ${l.description}`.toLowerCase().includes(q),
					),
			}),
			create: (b) =>
				store.createLoreLibrary({
					...(pickPatch(b, [], true) as {
						entries?: readonly LoreLibraryEntry[];
					}),
					name: requireText(b.name, "name"),
				}),
			get: (id) => store.getLoreLibrary(id),
			update: (id, b) => store.updateLoreLibrary(id, pickPatch(b, [])),
			remove: (id) => store.deleteLoreLibrary(id),
		};
	}
	if (kind === "text-transforms") {
		return {
			label: "文本变换",
			keys: sp(
				"name findRegex replaceString trimStrings placement disabled displayOnly promptOnly minDepth maxDepth macroMode sortOrder ext",
			),
			list: () => {
				const d = url.searchParams.get("disabled");
				return {
					transforms: store
						.listTextTransforms()
						.filter(
							(t) =>
								(!q || t.name.toLowerCase().includes(q)) &&
								((d !== "true" && d !== "false") ||
									t.disabled === (d === "true")),
						),
				};
			},
			create: (b) => {
				const findRegex = requireRawText(b.findRegex, "findRegex");
				assertSafeRegex(findRegex);
				const replaceString = optStr(b.replaceString, "replaceString");
				if (replaceString === undefined)
					throw fieldError("replaceString", "必填");
				return store.createTextTransform({
					...pickPatch(b, [], true),
					name: requireText(b.name, "name"),
					findRegex,
					replaceString,
				});
			},
			get: (id) => store.getTextTransform(id),
			update: (id, b) => {
				if (b.findRegex !== undefined)
					assertSafeRegex(requireRawText(b.findRegex, "findRegex"));
				return store.updateTextTransform(id, pickPatch(b, []));
			},
			remove: (id) => store.deleteTextTransform(id),
		};
	}
	if (kind === "quick-replies") {
		const save = (list: readonly QuickReplySetDto[]) => {
			const json: JsonValue = JSON.parse(JSON.stringify(list));
			store.setAppValue(QR_KEY, json);
		};
		return {
			label: "快捷指令集",
			keys: sp("name scope scopeId description enabled items"),
			list: () => {
				const [sc, sid] = [gp("scope"), gp("scopeId")];
				return {
					sets: readQr(store).filter(
						(s) => (!sc || s.scope === sc) && (!sid || s.scopeId === sid),
					),
				};
			},
			create: (b) => {
				const all = readQr(store);
				const c = makeQr(b);
				if (all.some((s) => s.id === c.id))
					throw new HttpError(409, "conflict", "已存在");
				save([c, ...all]);
				return c;
			},
			get: (id) => readQr(store).find((s) => s.id === id) ?? null,
			update: (id, b) => {
				const all = readQr(store);
				const i = all.findIndex((s) => s.id === id);
				if (i < 0 || !all[i]) throw new HttpError(404, "not_found", "不存在");
				all[i] = makeQr(b, all[i]);
				save(all);
				return all[i];
			},
			remove: (id) => {
				const all = readQr(store);
				const next = all.filter((s) => s.id !== id);
				if (next.length === all.length) return false;
				save(next);
				return true;
			},
		};
	}
	return null;
}

/** 分发一等资产库、故事多设定库绑定与内容寻址媒体块上传路由。 */
export async function handleAssetsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	opts: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const [p0, p1, p2, p3] = parts;
	if (p0 === "media" && p1 === "blobs" && parts.length === 2) {
		requireMethod(method, ["POST"]);
		await uploadMedia(req, res, url, opts);
		return true;
	}
	if (p0 === "stories" && p1 && p2 === "lore-libraries" && parts.length <= 4) {
		await handleLoreLinks(req, res, url, method, opts, p1, p3);
		return true;
	}
	if (p0 !== "assets") return false;
	if (p1 === "profiles" && parts.length === 4 && p2 && p3 === "start-story") {
		requireMethod(method, ["POST"]);
		await startStory(req, res, opts, p2);
		return true;
	}
	const spec = p1 ? getSpec(opts.store, url, p1) : null;
	if (!spec) throw new HttpError(404, "not_found", "没有这个资产接口");
	await runCrud(req, res, method, opts, parts, spec);
	return true;
}
