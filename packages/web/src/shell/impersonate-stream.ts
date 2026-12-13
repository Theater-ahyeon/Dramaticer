import {
	type ApiErrorBody,
	IMPERSONATE_SSE_EVENT_NAMES,
	type ImpersonateCompletedPayload,
	type ImpersonateRequest,
	type TextDeltaPayload,
} from "@dramaticer/protocol";
import { ApiError, readApiError } from "../api/http";
import { parseNamedSseStream } from "../api/sse";

const IMPERSONATE_EVENTS: ReadonlySet<string> = new Set(
	Object.values(IMPERSONATE_SSE_EVENT_NAMES),
);

/** 接通后端 `POST /api/stories/:id/impersonate` SSE，实时将代笔结果写入写作台。 */
export async function streamImpersonateDraft(
	storyId: string,
	request: ImpersonateRequest,
	options: {
		readonly signal?: AbortSignal;
		readonly onDelta: (accumulated: string) => void;
		readonly fetchImpl?: typeof fetch;
	},
): Promise<string> {
	const doFetch = options.fetchImpl ?? fetch;
	const response = await doFetch(
		`/api/stories/${encodeURIComponent(storyId)}/impersonate`,
		{
			method: "POST",
			credentials: "include",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request),
			...(options.signal ? { signal: options.signal } : {}),
		},
	);
	if (!response.ok) throw await readApiError(response);
	if (response.body === null) {
		throw new ApiError(0, { code: "internal", message: "代笔流未返回内容" });
	}
	let acc = "";
	for await (const ev of parseNamedSseStream(
		response.body,
		IMPERSONATE_EVENTS,
	)) {
		if (ev.event === IMPERSONATE_SSE_EVENT_NAMES.textDelta) {
			acc += (ev.data as TextDeltaPayload).delta;
			options.onDelta(acc);
		} else if (ev.event === IMPERSONATE_SSE_EVENT_NAMES.completed) {
			const done = ev.data as ImpersonateCompletedPayload;
			acc = done.text || acc;
			options.onDelta(acc);
			return acc;
		} else if (ev.event === IMPERSONATE_SSE_EVENT_NAMES.error) {
			throw new ApiError(0, ev.data as ApiErrorBody);
		}
	}
	return acc;
}

export interface SpeechRecognitionLike {
	lang: string;
	interimResults: boolean;
	maxAlternatives: number;
	onresult:
		| ((event: {
				readonly results: {
					readonly [index: number]:
						| {
								readonly [index: number]:
									| { readonly transcript: string }
									| undefined;
						  }
						| undefined;
				};
		  }) => void)
		| null;
	onerror: (() => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
	if (typeof window === "undefined") return null;
	const win = window as unknown as {
		SpeechRecognition?: SpeechRecognitionCtor;
		webkitSpeechRecognition?: SpeechRecognitionCtor;
	};
	return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}
