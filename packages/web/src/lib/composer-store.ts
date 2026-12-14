/**
 * 按故事隔离的写作台外部状态存储（D4）：
 * - 输入变化只通知订阅写作台的组件，避免整页 React 重绘；
 * - 草稿落盘使用 400ms 防抖，切故事或销毁时自动冲刷未写草稿；
 * - 复用既有的 localStorage 键格式，与旧壳草稿无缝互通。
 */

import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

export type ComposerSendKind = "ic" | "ooc" | "note";

export interface StoryComposerDraft {
	readonly text: string;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
	readonly updatedAt: number;
}

export interface ComposerSnapshot {
	readonly storyId: string;
	readonly text: string;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
	readonly dirty: boolean;
}

export interface DraftStorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface ComposerStoreOptions {
	readonly initialStoryId?: string;
	readonly debounceMs?: number;
	readonly storage?: DraftStorageLike | null;
	readonly now?: () => number;
}

export interface ComposerStore {
	getSnapshot(): ComposerSnapshot;
	subscribe(listener: () => void): () => void;
	setStory(storyId: string): void;
	setText(text: string): void;
	setSendKind(sendKind: ComposerSendKind): void;
	setOocNote(oocNote: string): void;
	patch(
		partial: Partial<Pick<ComposerSnapshot, "text" | "sendKind" | "oocNote">>,
	): void;
	clear(): void;
	flush(): void;
	dispose(): void;
}

export const COMPOSER_DRAFT_DEBOUNCE_MS = 400;

const DRAFT_INDEX_KEY = "dramaticer.draftIndex";
const DRAFT_PREFIX = "dramaticer.draft.";
const MAX_SAVED_DRAFTS = 24;

function isSendKind(value: unknown): value is ComposerSendKind {
	return value === "ic" || value === "ooc" || value === "note";
}

function defaultStorage(): DraftStorageLike | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage : null;
	} catch {
		return null;
	}
}

function isEmptyDraft(draft: {
	readonly text: string;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
}): boolean {
	return draft.text === "" && draft.oocNote === "" && draft.sendKind === "ic";
}

export function loadStoryDraft(
	storyId: string,
	storage: DraftStorageLike | null = defaultStorage(),
	now: () => number = () => Date.now(),
): StoryComposerDraft | null {
	if (!storyId || storage === null) return null;
	try {
		const raw = storage.getItem(`${DRAFT_PREFIX}${storyId}`);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<StoryComposerDraft>;
		const text = typeof parsed.text === "string" ? parsed.text : "";
		const oocNote = typeof parsed.oocNote === "string" ? parsed.oocNote : "";
		const sendKind: ComposerSendKind = isSendKind(parsed.sendKind)
			? parsed.sendKind
			: "ic";
		if (isEmptyDraft({ text, sendKind, oocNote })) return null;
		return {
			text,
			sendKind,
			oocNote,
			updatedAt:
				typeof parsed.updatedAt === "number" ? parsed.updatedAt : now(),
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
	storage: DraftStorageLike | null = defaultStorage(),
	now: () => number = () => Date.now(),
): void {
	if (!storyId || storage === null) return;
	if (isEmptyDraft(draft)) {
		clearStoryDraft(storyId, storage);
		return;
	}
	try {
		const payload: StoryComposerDraft = {
			text: draft.text,
			sendKind: draft.sendKind,
			oocNote: draft.oocNote,
			updatedAt: now(),
		};
		storage.setItem(`${DRAFT_PREFIX}${storyId}`, JSON.stringify(payload));
		const indexRaw = storage.getItem(DRAFT_INDEX_KEY);
		const prev: string[] = indexRaw
			? (JSON.parse(indexRaw) as unknown[]).filter(
					(item): item is string => typeof item === "string",
				)
			: [];
		const next = [storyId, ...prev.filter((id) => id !== storyId)];
		while (next.length > MAX_SAVED_DRAFTS) {
			const evicted = next.pop();
			if (evicted !== undefined) {
				storage.removeItem(`${DRAFT_PREFIX}${evicted}`);
			}
		}
		storage.setItem(DRAFT_INDEX_KEY, JSON.stringify(next));
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "composer.index.write",
			fallback: "仅保留内存草稿",
			error,
		});
	}
}

export function clearStoryDraft(
	storyId: string,
	storage: DraftStorageLike | null = defaultStorage(),
): void {
	if (!storyId || storage === null) return;
	try {
		storage.removeItem(`${DRAFT_PREFIX}${storyId}`);
		const indexRaw = storage.getItem(DRAFT_INDEX_KEY);
		if (!indexRaw) return;
		const prev = (JSON.parse(indexRaw) as unknown[]).filter(
			(item): item is string => typeof item === "string" && item !== storyId,
		);
		storage.setItem(DRAFT_INDEX_KEY, JSON.stringify(prev));
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "composer.index.remove",
			fallback: "仅保留内存草稿",
			error,
		});
	}
}

function makeSnapshot(
	storyId: string,
	text: string,
	sendKind: ComposerSendKind,
	oocNote: string,
): ComposerSnapshot {
	return {
		storyId,
		text,
		sendKind,
		oocNote,
		dirty: !isEmptyDraft({ text, sendKind, oocNote }),
	};
}

export function createComposerStore(
	options: ComposerStoreOptions = {},
): ComposerStore {
	const debounceMs = Math.max(
		0,
		options.debounceMs ?? COMPOSER_DRAFT_DEBOUNCE_MS,
	);
	const storage =
		options.storage === undefined ? defaultStorage() : options.storage;
	const now = options.now ?? (() => Date.now());
	const listeners = new Set<() => void>();

	const readInitial = (storyId: string): ComposerSnapshot => {
		const loaded = loadStoryDraft(storyId, storage, now);
		return loaded === null
			? makeSnapshot(storyId, "", "ic", "")
			: makeSnapshot(storyId, loaded.text, loaded.sendKind, loaded.oocNote);
	};

	let snapshot = readInitial(options.initialStoryId ?? "");
	let timer: ReturnType<typeof setTimeout> | null = null;
	let pendingSave = false;

	const cancelTimer = (): void => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};

	const emit = (): void => {
		for (const listener of listeners) listener();
	};

	const persistNow = (): void => {
		cancelTimer();
		if (!pendingSave) return;
		pendingSave = false;
		if (!snapshot.storyId) return;
		saveStoryDraft(
			snapshot.storyId,
			{
				text: snapshot.text,
				sendKind: snapshot.sendKind,
				oocNote: snapshot.oocNote,
			},
			storage,
			now,
		);
	};

	const schedulePersist = (): void => {
		if (!snapshot.storyId) return;
		pendingSave = true;
		cancelTimer();
		if (debounceMs === 0) {
			persistNow();
			return;
		}
		timer = setTimeout(() => {
			timer = null;
			persistNow();
		}, debounceMs);
	};

	const update = (
		partial: Partial<Pick<ComposerSnapshot, "text" | "sendKind" | "oocNote">>,
	): void => {
		const nextText = partial.text ?? snapshot.text;
		const nextSendKind = partial.sendKind ?? snapshot.sendKind;
		const nextOocNote = partial.oocNote ?? snapshot.oocNote;
		if (
			nextText === snapshot.text &&
			nextSendKind === snapshot.sendKind &&
			nextOocNote === snapshot.oocNote
		) {
			return;
		}
		snapshot = makeSnapshot(
			snapshot.storyId,
			nextText,
			nextSendKind,
			nextOocNote,
		);
		schedulePersist();
		emit();
	};

	return {
		getSnapshot(): ComposerSnapshot {
			return snapshot;
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		setStory(storyId: string): void {
			if (storyId === snapshot.storyId) return;
			persistNow();
			snapshot = readInitial(storyId);
			emit();
		},

		setText(text: string): void {
			update({ text });
		},

		setSendKind(sendKind: ComposerSendKind): void {
			update({ sendKind });
		},

		setOocNote(oocNote: string): void {
			update({ oocNote });
		},

		patch(partial): void {
			update(partial);
		},

		clear(): void {
			cancelTimer();
			pendingSave = false;
			if (snapshot.storyId) {
				clearStoryDraft(snapshot.storyId, storage);
			}
			const next = makeSnapshot(snapshot.storyId, "", "ic", "");
			if (
				next.text === snapshot.text &&
				next.sendKind === snapshot.sendKind &&
				next.oocNote === snapshot.oocNote
			) {
				return;
			}
			snapshot = next;
			emit();
		},

		flush(): void {
			persistNow();
		},

		dispose(): void {
			persistNow();
			listeners.clear();
		},
	};
}
