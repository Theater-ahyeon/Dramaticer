import type { IncomingMessage, ServerResponse } from "node:http";
import {
	handleCanonBookItem,
	handleCanonBooksCollection,
	handleCanonChapterItem,
	handleCanonChapterMutation,
	handleCanonPackageImport,
} from "./routes-books.js";
import {
	CanonHttpError,
	type CanonRouteContext,
	pathSegments,
	requireMethod,
} from "./routes-common.js";
import {
	handleCanonChapterExtractRoute,
	handleCanonCompileStart,
	handleCanonCompiledGet,
	handleCanonEstimateGet,
	handleCanonExportGet,
	handleCanonExtractBookRoute,
	handleCanonExtractOverview,
} from "./routes-extract.js";
import { handleStartCanonStoryRoute } from "./routes-start.js";
import { handleStoryCanonRoute } from "./routes-story.js";

export async function handleCanonRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	ctx: CanonRouteContext,
): Promise<void> {
	const parts = pathSegments(url.pathname);
	if (parts[0] !== "canon") {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	if (parts[1] === "start-story" && parts.length === 2) {
		requireMethod(method, ["POST"]);
		await handleStartCanonStoryRoute(req, res, ctx);
		return;
	}
	if (parts[1] === "extract" && parts.length === 2) {
		requireMethod(method, ["GET"]);
		handleCanonExtractOverview(res, ctx);
		return;
	}
	if (parts[1] === "packages" && parts[2] === "import" && parts.length === 3) {
		requireMethod(method, ["POST"]);
		await handleCanonPackageImport(req, res, ctx);
		return;
	}
	if (parts[1] !== "books") {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	const bookId = parts[2];
	if (bookId === undefined) {
		if (parts.length !== 2) {
			throw new CanonHttpError(404, "not_found", "没有这个接口");
		}
		await handleCanonBooksCollection(req, res, method, ctx);
		return;
	}
	if (parts.length === 3) {
		handleCanonBookItem(res, method, ctx, bookId);
		return;
	}
	if (parts[3] === "compile" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		await handleCanonCompileStart(res, ctx, bookId);
		return;
	}
	if (parts[3] === "compiled" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		handleCanonCompiledGet(res, url, ctx, bookId);
		return;
	}
	if (parts[3] === "export" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		handleCanonExportGet(res, url, ctx, bookId);
		return;
	}
	if (parts[3] === "estimate" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		await handleCanonEstimateGet(res, ctx, bookId);
		return;
	}
	if (parts[3] === "extract") {
		await handleCanonExtractBookRoute(res, url, method, ctx, bookId, parts);
		return;
	}
	const chapterId = parts[4];
	if (parts[3] !== "chapters" || chapterId === undefined) {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	if (parts.length === 6 && parts[5] === "extract") {
		requireMethod(method, ["POST"]);
		await handleCanonChapterExtractRoute(req, res, ctx, bookId, chapterId);
		return;
	}
	if (parts.length === 5) {
		await handleCanonChapterItem(req, res, method, ctx, bookId, chapterId);
		return;
	}
	if (parts.length !== 6) {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	const action = parts[5];
	if (action === undefined) {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	requireMethod(method, ["POST"]);
	await handleCanonChapterMutation(req, res, ctx, bookId, chapterId, action);
}

export async function dispatchCanonApiRoute(input: {
	readonly req: IncomingMessage;
	readonly res: ServerResponse;
	readonly url: URL;
	readonly method: string;
	readonly parts: readonly string[];
	readonly ctx: CanonRouteContext;
}): Promise<boolean> {
	const [first, second, third] = input.parts;
	if (first === "canon") {
		await handleCanonRoute(
			input.req,
			input.res,
			input.url,
			input.method,
			input.ctx,
		);
		return true;
	}
	if (first === "stories" && second !== undefined && third === "canon") {
		await handleStoryCanonRoute(
			input.req,
			input.res,
			input.url,
			input.method,
			input.ctx,
			second,
		);
		return true;
	}
	return false;
}
