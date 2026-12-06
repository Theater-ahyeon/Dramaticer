/** 按故事持久化未发送输入台草稿，防止切换记忆/设定/刷新丢失长段输入。 */

export type ComposerSendKind = "ic" | "ooc" | "note";

export interface StoryComposerDraft {
	readonly text: string;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
	readonly updatedAt: number;
}

const DRAFT_INDEX_KEY = "dramaticer.draftIndex";
const DRAFT_PREFIX = "dramaticer.draft.";
const MAX_SAVED_DRAFTS = 24;

function isSendKind(value: unknown): value is ComposerSendKind {
	return value === "ic" || value === "ooc" || value === "note";
}

export function loadStoryDraft(storyId: string): StoryComposerDraft | null {
	if (!storyId) return null;
	try {
		const raw = localStorage.getItem(`${DRAFT_PREFIX}${storyId}`);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<StoryComposerDraft>;
		const text = typeof parsed.text === "string" ? parsed.text : "";
		const oocNote = typeof parsed.oocNote === "string" ? parsed.oocNote : "";
		const sendKind: ComposerSendKind = isSendKind(parsed.sendKind)
			? parsed.sendKind
			: "ic";
		if (text === "" && oocNote === "" && sendKind === "ic") return null;
		return {
			text,
			sendKind,
			oocNote,
			updatedAt:
				typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
		};
	} catch {
		return null;
	}
}

export function saveStoryDraft(
	storyId: string,
	draft: {
		readonly text: string;
		readonly sendKind: ComposerSendKind;
		readonly oocNote: string;
	},
): void {
	if (!storyId) return;
	if (draft.text === "" && draft.oocNote === "" && draft.sendKind === "ic") {
		clearStoryDraft(storyId);
		return;
	}
	try {
		const payload: StoryComposerDraft = {
			text: draft.text,
			sendKind: draft.sendKind,
			oocNote: draft.oocNote,
			updatedAt: Date.now(),
		};
		localStorage.setItem(`${DRAFT_PREFIX}${storyId}`, JSON.stringify(payload));
		const indexRaw = localStorage.getItem(DRAFT_INDEX_KEY);
		const prev: string[] = indexRaw
			? (JSON.parse(indexRaw) as unknown[]).filter(
					(item): item is string => typeof item === "string",
				)
			: [];
		const next = [storyId, ...prev.filter((id) => id !== storyId)];
		while (next.length > MAX_SAVED_DRAFTS) {
			const evicted = next.pop();
			if (evicted !== undefined) {
				localStorage.removeItem(`${DRAFT_PREFIX}${evicted}`);
			}
		}
		localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(next));
	} catch {
		// 隐私模式或存储配额不足时静默降级。
	}
}

export function clearStoryDraft(storyId: string): void {
	if (!storyId) return;
	try {
		localStorage.removeItem(`${DRAFT_PREFIX}${storyId}`);
		const indexRaw = localStorage.getItem(DRAFT_INDEX_KEY);
		if (!indexRaw) return;
		const prev = (JSON.parse(indexRaw) as unknown[]).filter(
			(item): item is string => typeof item === "string" && item !== storyId,
		);
		localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(prev));
	} catch {
		// 忽略存储不可用错误。
	}
}
