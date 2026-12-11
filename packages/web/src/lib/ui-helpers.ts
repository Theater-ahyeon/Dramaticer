import { formatLocalizedLedgerError } from "@dramaticer/core/ledger-labels";

const STORY_MUTATED_EVENT = "dramaticer:story-mutated";

export function errorText(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	return formatLocalizedLedgerError(raw);
}

/** 判断当前键盘事件是否处于中文等输入法组合态（兼容 Safari / Windows 拼音 keyCode 229）。 */
export function isImeComposing(event: {
	readonly key: string;
	readonly keyCode?: number;
	readonly nativeEvent?: {
		readonly isComposing?: boolean;
		readonly keyCode?: number;
	};
}): boolean {
	return (
		event.nativeEvent?.isComposing === true ||
		event.nativeEvent?.keyCode === 229 ||
		event.keyCode === 229 ||
		event.key === "Process"
	);
}

export function emitStoryMutated(storyId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent(STORY_MUTATED_EVENT, { detail: { storyId } }),
	);
}

export function onStoryMutated(
	storyId: string,
	listener: () => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event) => {
		const detail = (event as CustomEvent<{ storyId?: string }>).detail;
		if (detail?.storyId === undefined || detail.storyId === storyId) {
			listener();
		}
	};
	window.addEventListener(STORY_MUTATED_EVENT, handler);
	return () => window.removeEventListener(STORY_MUTATED_EVENT, handler);
}
