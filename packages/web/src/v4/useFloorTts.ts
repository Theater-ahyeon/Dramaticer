import type {
	DisplayedContent,
	TtsAttributedParagraph,
	TtsStorySettings,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { api } from "../api";
import {
	type SpeakableParagraph,
	extractSpeakableParagraphs,
} from "./FloorProse";
import type { FloorMeta, PathNode } from "./FloorRow";
import {
	EMPTY_NODE_TTS_SNAPSHOT,
	type FloorNodeTtsSnapshot,
	type TtsMiniBarSnapshot,
	type TtsPlaybackController,
	type TtsPlaybackControllerOptions,
	type TtsPlaybackState,
	areTtsMiniBarSnapshotsEqual,
	buildTtsMiniBarSnapshot,
	createTtsPlaybackController,
	loadTtsAutoContinue,
	saveTtsAutoContinue,
	scrollTtsParagraphIntoView,
} from "./tts-player";

export {
	EMPTY_NODE_TTS_SNAPSHOT,
	TTS_AUTO_CONTINUE_KEY,
	type FloorNodeTtsSnapshot,
	type TtsMiniBarSnapshot,
	loadTtsAutoContinue,
	saveTtsAutoContinue,
} from "./tts-player";

export interface FloorTtsInputs {
	readonly storyId: string;
	readonly ttsActive: boolean;
	readonly ttsSettings: TtsStorySettings | null;
	readonly nodes: readonly PathNode[];
	readonly parsed: ReadonlyMap<string, readonly DisplayedContent[]>;
	readonly metaById: ReadonlyMap<string, FloorMeta>;
	readonly onError: (message: string) => void;
}

export interface FloorTtsStoreOptions {
	readonly createController?: (
		opts: TtsPlaybackControllerOptions,
	) => TtsPlaybackController;
	readonly attributeParagraphs?: (
		storyId: string,
		nodeId: string,
	) => Promise<readonly TtsAttributedParagraph[]>;
	readonly scrollToParagraph?: (nodeId: string, paragraphIndex: number) => void;
	readonly loadAutoContinue?: () => boolean;
	readonly saveAutoContinue?: (enabled: boolean) => void;
}

const NOOP_UNSUB = () => {};
const MAX_ATTR_CONCURRENT = 3;

/** 独立朗读与整楼自动连播状态机：按 nodeId 定向订阅，不触发无关历史楼层重绘。 */
export function createFloorTtsStore(
	initial: FloorTtsInputs,
	options: FloorTtsStoreOptions = {},
) {
	let inputs = initial;
	let playback: TtsPlaybackState | null = null;
	let autoContinue = (options.loadAutoContinue ?? loadTtsAutoContinue)();
	let controller: TtsPlaybackController | null = null;
	let controllerStoryId: string | null = null;
	let disposed = false;
	let barSnap: TtsMiniBarSnapshot | null = null;

	const attrs = new Map<string, ReadonlyMap<number, TtsAttributedParagraph>>();
	const fetched = new Set<string>();
	const attrQueue: string[] = [];
	let attrInFlight = 0;
	const nodeSnaps = new Map<string, FloorNodeTtsSnapshot>();
	const nodeSubs = new Map<string, Set<() => void>>();
	const barSubs = new Set<() => void>();
	const paraCache = new WeakMap<
		readonly DisplayedContent[],
		readonly SpeakableParagraph[]
	>();

	const scrollTo = options.scrollToParagraph ?? scrollTtsParagraphIntoView;
	const persistAuto = options.saveAutoContinue ?? saveTtsAutoContinue;
	const fetchAttr =
		options.attributeParagraphs ??
		(async (sid: string, nid: string) =>
			(await api.attributeStoryTts(sid, { nodeId: nid })).paragraphs);

	const getParas = (nodeId: string): readonly SpeakableParagraph[] => {
		const items = inputs.parsed.get(nodeId);
		if (items === undefined) return [];
		const cached = paraCache.get(items);
		if (cached !== undefined) return cached;
		const list = extractSpeakableParagraphs(items);
		paraCache.set(items, list);
		return list;
	};

	const refreshNode = (nodeId: string) => {
		const prev = nodeSnaps.get(nodeId) ?? EMPTY_NODE_TTS_SNAPSHOT;
		const hit = inputs.ttsActive && playback?.nodeId === nodeId;
		const next: FloorNodeTtsSnapshot =
			!hit && (!inputs.ttsActive || !attrs.has(nodeId))
				? EMPTY_NODE_TTS_SNAPSHOT
				: {
						activeParagraph: hit ? (playback?.paragraphIndex ?? null) : null,
						status: hit ? (playback?.status ?? null) : null,
						speakers: inputs.ttsActive ? attrs.get(nodeId) : undefined,
					};
		if (
			prev.activeParagraph === next.activeParagraph &&
			prev.status === next.status &&
			prev.speakers === next.speakers
		) {
			return;
		}
		if (next === EMPTY_NODE_TTS_SNAPSHOT) nodeSnaps.delete(nodeId);
		else nodeSnaps.set(nodeId, next);
		for (const fn of nodeSubs.get(nodeId) ?? []) fn();
	};

	const refreshBar = () => {
		const next =
			inputs.ttsActive && playback !== null
				? buildTtsMiniBarSnapshot({
						playback,
						paragraphs: getParas(playback.nodeId),
						floorNo: inputs.metaById.get(playback.nodeId)?.no ?? null,
						speakerName:
							attrs.get(playback.nodeId)?.get(playback.paragraphIndex)
								?.speakerName || "旁白",
						autoContinue,
					})
				: null;
		if (areTtsMiniBarSnapshotsEqual(barSnap, next)) return;
		barSnap = next;
		for (const fn of barSubs) fn();
	};

	const setPlayback = (next: TtsPlaybackState | null) => {
		const prevId = playback?.nodeId ?? null;
		const nextId = next?.nodeId ?? null;
		playback = next;
		if (prevId !== null && prevId !== nextId) refreshNode(prevId);
		if (nextId !== null) refreshNode(nextId);
		refreshBar();
	};

	const step = (nodeId: string, paraIdx: number, delta: -1 | 1): boolean => {
		const paras = getParas(nodeId);
		const idx = paras.findIndex((p) => p.paragraphIndex === paraIdx);
		const target = idx >= 0 ? paras[idx + delta] : undefined;
		if (target === undefined) return false;
		const speaker = attrs.get(nodeId)?.get(target.paragraphIndex) ?? null;
		withCtrl((c) =>
			c.playParagraph(nodeId, target.paragraphIndex, target.text, speaker),
		);
		scrollTo(nodeId, target.paragraphIndex);
		return true;
	};

	const ctrlFactory = options.createController ?? createTtsPlaybackController;

	const withCtrl = (run: (ctrl: TtsPlaybackController) => void) => {
		if (disposed || !inputs.ttsActive) return;
		if (controller === null || controllerStoryId !== inputs.storyId) {
			controller?.stop();
			controller = ctrlFactory({
				storyId: inputs.storyId,
				getSettings: () => inputs.ttsSettings,
				onStateChange: setPlayback,
				onEnded: (e) => {
					if (!disposed && inputs.ttsActive && autoContinue) {
						step(e.nodeId, e.paragraphIndex, 1);
					}
				},
				onError: (msg) => inputs.onError(msg),
			});
			controllerStoryId = inputs.storyId;
		}
		run(controller);
	};

	const reset = () => {
		controller?.stop();
		controller = null;
		controllerStoryId = null;
		setPlayback(null);
	};

	const pumpAttr = (sid: string) => {
		while (attrInFlight < MAX_ATTR_CONCURRENT && attrQueue.length > 0) {
			const nodeId = attrQueue.shift();
			if (nodeId === undefined) break;
			attrInFlight += 1;
			void fetchAttr(sid, nodeId)
				.then((list) => {
					if (disposed || inputs.storyId !== sid) return;
					attrs.set(nodeId, new Map(list.map((p) => [p.paragraphIndex, p])));
					refreshNode(nodeId);
					if (playback?.nodeId === nodeId) refreshBar();
				})
				.catch(() => {
					if (inputs.storyId === sid) fetched.delete(nodeId);
				})
				.finally(() => {
					attrInFlight = Math.max(0, attrInFlight - 1);
					if (!disposed && inputs.ttsActive && inputs.storyId === sid) {
						pumpAttr(sid);
					}
				});
		}
	};

	const syncInputs = (next: FloorTtsInputs) => {
		const storyChanged = inputs.storyId !== next.storyId;
		const disabled = inputs.ttsActive && !next.ttsActive;
		inputs = next;
		if (storyChanged || disabled) {
			reset();
			attrQueue.length = 0;
			const touched = new Set([...attrs.keys(), ...nodeSnaps.keys()]);
			if (storyChanged) {
				attrs.clear();
				fetched.clear();
			}
			for (const id of touched) refreshNode(id);
		}
		if (next.ttsActive) {
			if (controller === null || controllerStoryId !== next.storyId) {
				withCtrl(() => {});
			}
			const sid = next.storyId;
			for (const node of next.nodes) {
				if (node.role !== "assistant" || fetched.has(node.id)) continue;
				fetched.add(node.id);
				attrQueue.push(node.id);
			}
			pumpAttr(sid);
		}
		refreshBar();
	};

	const setAutoContinue = (enabled: boolean) => {
		if (autoContinue === enabled) return;
		autoContinue = enabled;
		persistAuto(enabled);
		refreshBar();
	};

	const stepActive = (delta: -1 | 1) =>
		inputs.ttsActive && playback !== null
			? step(playback.nodeId, playback.paragraphIndex, delta)
			: false;

	const subscribe = (
		set: Set<() => void>,
		fn: () => void,
		onEmpty?: () => void,
	) => {
		set.add(fn);
		return () => {
			set.delete(fn);
			if (set.size === 0) onEmpty?.();
		};
	};

	return {
		subscribeBar: (fn: () => void) => subscribe(barSubs, fn),
		getBarSnapshot: () => barSnap,
		subscribeNode(nodeId: string, fn: () => void) {
			const set = nodeSubs.get(nodeId) ?? new Set<() => void>();
			nodeSubs.set(nodeId, set);
			return subscribe(set, fn, () => void nodeSubs.delete(nodeId));
		},
		getNodeSnapshot: (id: string) =>
			nodeSnaps.get(id) ?? EMPTY_NODE_TTS_SNAPSHOT,
		toggleParagraph: (
			nid: string,
			idx: number,
			text: string,
			speaker: TtsAttributedParagraph | null,
		) => withCtrl((c) => c.toggleParagraph(nid, idx, text, speaker)),
		pause: () => controller?.pause(),
		resume: () => controller?.resume(),
		togglePause: () => controller?.togglePause(),
		prevParagraph: () => stepActive(-1),
		nextParagraph: () => stepActive(1),
		stop: () => controller?.stop(),
		setAutoContinue,
		toggleAutoContinue: () => setAutoContinue(!autoContinue),
		syncInputs,
		dispose: () => {
			disposed = true;
			attrQueue.length = 0;
			reset();
			barSubs.clear();
			nodeSubs.clear();
		},
	};
}

export type FloorTtsStore = ReturnType<typeof createFloorTtsStore>;

export function useFloorTts(inputs: FloorTtsInputs): FloorTtsStore {
	const ref = useRef<FloorTtsStore | null>(null);
	if (ref.current === null) ref.current = createFloorTtsStore(inputs);
	const store = ref.current;
	// biome-ignore lint/correctness/useExhaustiveDependencies: 显式同步 inputs 字段
	useEffect(
		() => store.syncInputs(inputs),
		[
			store,
			inputs.storyId,
			inputs.ttsActive,
			inputs.ttsSettings,
			inputs.nodes,
			inputs.parsed,
			inputs.metaById,
			inputs.onError,
		],
	);
	useEffect(() => () => store.dispose(), [store]);
	return store;
}

export function useFloorTtsBarState(
	store: FloorTtsStore,
): TtsMiniBarSnapshot | null {
	const sub = useCallback((fn: () => void) => store.subscribeBar(fn), [store]);
	return useSyncExternalStore(
		sub,
		() => store.getBarSnapshot(),
		() => store.getBarSnapshot(),
	);
}

export function useFloorTtsNodeState(
	store: FloorTtsStore | undefined,
	nodeId: string,
): FloorNodeTtsSnapshot {
	const sub = useCallback(
		(fn: () => void) =>
			store === undefined ? NOOP_UNSUB : store.subscribeNode(nodeId, fn),
		[store, nodeId],
	);
	const get = () =>
		store === undefined
			? EMPTY_NODE_TTS_SNAPSHOT
			: store.getNodeSnapshot(nodeId);
	return useSyncExternalStore(sub, get, get);
}
