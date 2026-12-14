import {
	API_ERROR_CODES,
	type ApiErrorBody,
	type ApiErrorResponse,
	SSE_EVENT_NAMES,
} from "@dramaticer/protocol";
import { type SseEvent, parseSseStream } from "./sse";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
	/** 默认同源；测试与独立部署时可以指向别的地址。 */
	readonly baseUrl?: string;
	readonly fetch?: FetchLike;
}

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: ApiErrorBody,
	) {
		super(body.message);
		this.name = "ApiError";
	}
}

export function isCasConflictApiError(error: unknown): boolean {
	if (!(error instanceof ApiError)) return false;
	if (error.status !== 409 && error.body.code !== "conflict") return false;
	const details = error.body.details;
	return (
		typeof details === "object" &&
		details !== null &&
		(details as { readonly code?: unknown }).code === "CAS_CONFLICT"
	);
}

export function isNoChannelApiError(error: unknown): boolean {
	if (!(error instanceof ApiError)) return false;
	const details = error.body.details;
	if (
		typeof details === "object" &&
		details !== null &&
		(details as { readonly code?: unknown }).code === "NO_CHANNEL"
	) {
		return true;
	}
	return /还没有连接.*模型|尚未配置.*模型|不在渠道配置里|已经被停用|没有配置渠道/.test(
		error.message,
	);
}

/** 浏览器 fetch 要绑定 window，自己包一层可以安全地当值传递。 */
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export class HttpTransport {
	readonly baseUrl: string;
	private readonly fetchImpl: FetchLike;

	constructor(options: ApiClientOptions = {}) {
		this.baseUrl = options.baseUrl ?? "";
		this.fetchImpl = options.fetch ?? defaultFetch;
	}

	async json<T>(method: string, path: string, body?: unknown): Promise<T> {
		const response = await this.send(method, path, body);
		return (await response.json()) as T;
	}

	async send(
		method: string,
		path: string,
		body?: unknown,
		signal?: AbortSignal,
		extraHeaders?: Readonly<Record<string, string>>,
	): Promise<Response> {
		const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
		if (body !== undefined) {
			headers["Content-Type"] = "application/json";
		}
		const init: RequestInit = {
			method,
			credentials: "include",
			...(signal === undefined ? {} : { signal }),
			...(Object.keys(headers).length > 0 ? { headers } : {}),
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		};
		return this.dispatch(path, init);
	}

	async sendBinary(
		method: string,
		path: string,
		bytes: Uint8Array,
		contentType = "application/octet-stream",
		signal?: AbortSignal,
	): Promise<Response> {
		const init: RequestInit = {
			method,
			credentials: "include",
			...(signal === undefined ? {} : { signal }),
			headers: { "Content-Type": contentType },
			body: new Uint8Array(bytes),
		};
		return this.dispatch(path, init);
	}

	async binaryJson<T>(
		method: string,
		path: string,
		bytes: Uint8Array,
		contentType = "application/octet-stream",
		signal?: AbortSignal,
	): Promise<T> {
		const response = await this.sendBinary(
			method,
			path,
			bytes,
			contentType,
			signal,
		);
		return (await response.json()) as T;
	}

	async downloadBinary(
		path: string,
		signal?: AbortSignal,
	): Promise<{ readonly bytes: Uint8Array; readonly filename: string | null }> {
		const response = await this.send("GET", path, undefined, signal);
		const buffer = await response.arrayBuffer();
		const disposition = response.headers.get("content-disposition");
		return {
			bytes: new Uint8Array(buffer),
			filename: parseContentDispositionFilename(disposition),
		};
	}

	private async dispatch(path: string, init: RequestInit): Promise<Response> {
		let response: Response;
		try {
			response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new ApiError(0, { code: "internal", message: "无法连接服务端" });
		}
		if (!response.ok) throw await readApiError(response);
		return response;
	}

	async *stream(
		path: string,
		body: unknown,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		const response = await this.send("POST", path, body, signal);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const event of parseSseStream(response.body)) {
			if (event.event === SSE_EVENT_NAMES.turnError) {
				throw new ApiError(0, event.data);
			}
			yield event;
		}
	}
}

export function storyPath(storyId: string): string {
	return `/api/stories/${encodeURIComponent(storyId)}`;
}

export function canonBookPath(bookId: string): string {
	return `/api/canon/books/${encodeURIComponent(bookId)}`;
}

export function nodePath(nodeId: string): string {
	return `/api/nodes/${encodeURIComponent(nodeId)}`;
}

export function queryText(query: URLSearchParams): string {
	const text = query.toString();
	return text.length === 0 ? "" : `?${text}`;
}

export function isAbortError(error: unknown): boolean {
	if (error instanceof DOMException && error.name === "AbortError") return true;
	return error instanceof Error && error.name === "AbortError";
}

export async function readApiError(response: Response): Promise<ApiError> {
	const fallback: ApiErrorBody = {
		code: "internal",
		message: `请求失败（HTTP ${response.status}）`,
	};
	try {
		const parsed: unknown = await response.json();
		if (isApiErrorResponse(parsed)) {
			return new ApiError(response.status, parsed.error);
		}
	} catch {
		return new ApiError(response.status, fallback);
	}
	return new ApiError(response.status, fallback);
}

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
	if (typeof value !== "object" || value === null || !("error" in value)) {
		return false;
	}
	const error = value.error;
	if (
		typeof error !== "object" ||
		error === null ||
		!("code" in error) ||
		!("message" in error)
	) {
		return false;
	}
	return (
		typeof error.message === "string" &&
		typeof error.code === "string" &&
		(API_ERROR_CODES as readonly string[]).includes(error.code)
	);
}

function parseContentDispositionFilename(header: string | null): string | null {
	if (!header) return null;
	const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
	if (utf8Match?.[1]) {
		try {
			return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
		} catch {
			return utf8Match[1].trim().replace(/^"|"$/g, "");
		}
	}
	const basicMatch = /filename="?([^";]+)"?/i.exec(header);
	return basicMatch?.[1] ? basicMatch[1].trim() : null;
}
