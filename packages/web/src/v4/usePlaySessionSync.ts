import type { BackgroundHealthView } from "@dramaticer/protocol";
import {
	type Dispatch,
	type MutableRefObject,
	type RefObject,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import { usePaletteCommands } from "./Shell";
import { useOverlayEscape } from "./overlay-stack";
import type { Step } from "./play-session-types";
import { PUSH_TURN_TEXT } from "./push";
import { onStoryMutated } from "./ui";
import { useServerEvents } from "./useServerEvents";

/** 协调游玩页后台健康轮询、输入台高度同步、全局窗口事件、抽屉键盘关闭、命令面板与本地偏好持久化。 */
export function usePlaySessionSync(input: {
	readonly storyId: string;
	readonly active?: boolean;
	readonly dockTick: number;
	readonly dockOpen: boolean;
	readonly setDockOpen: Dispatch<SetStateAction<boolean>>;
	readonly contextNodeId: string | null;
	readonly focusNode: string | null;
	readonly lastId: string | null;
	readonly notesOn: boolean;
	readonly setNotesOn: Dispatch<SetStateAction<boolean>>;
	readonly visualStageEnabled: boolean;
	readonly stageModeOpen: boolean;
	readonly setStageModeOpen: Dispatch<SetStateAction<boolean>>;
	readonly cmpRef: RefObject<HTMLDivElement | null>;
	readonly sheetRef: RefObject<HTMLDivElement | null>;
	readonly settledRefresh: () => void;
	readonly refresh: () => Promise<void>;
	readonly reloadSandbox: () => void;
	readonly reloadStoryPlugins: () => void;
	readonly consumeInitialHealth?: () => Promise<BackgroundHealthView>;
	readonly onCanonUpdated?: () => void;
	readonly openContextFull: (nodeId: string | null) => void;
	readonly composerHandlerRef: MutableRefObject<{
		readonly send: (text: string, step: Step | null) => void;
		readonly setText: (text: string) => void;
	}>;
}) {
	const {
		storyId,
		active = true,
		dockTick,
		dockOpen,
		setDockOpen,
		contextNodeId,
		focusNode,
		lastId,
		notesOn,
		setNotesOn,
		visualStageEnabled,
		stageModeOpen,
		setStageModeOpen,
		cmpRef,
		sheetRef,
		settledRefresh,
		refresh,
		reloadSandbox,
		reloadStoryPlugins,
		consumeInitialHealth,
		onCanonUpdated,
		openContextFull,
		composerHandlerRef,
	} = input;

	const [backgroundHealth, setBackgroundHealth] =
		useState<BackgroundHealthView | null>(null);
	const prevBgActiveRef = useRef(false);
	const settledRefreshRef = useRef(settledRefresh);
	settledRefreshRef.current = settledRefresh;
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const onCanonUpdatedRef = useRef(onCanonUpdated);
	onCanonUpdatedRef.current = onCanonUpdated;
	const consumeInitialHealthRef = useRef(consumeInitialHealth);
	consumeInitialHealthRef.current = consumeInitialHealth;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时清空后台健康状态
	useEffect(() => {
		setBackgroundHealth(null);
		prevBgActiveRef.current = false;
	}, [storyId]);

	const loadHealthRef = useRef<() => void>(() => {});
	const sseActive = useServerEvents(
		storyId || null,
		useCallback(
			(event) => {
				if (
					event.storyId !== undefined &&
					event.storyId !== null &&
					event.storyId !== storyId
				) {
					return;
				}
				if (event.kind === "jobs.updated") {
					loadHealthRef.current();
					settledRefreshRef.current();
				} else if (event.kind === "story.updated") {
					settledRefreshRef.current();
					void refreshRef.current();
				} else if (event.kind === "channels.updated") {
					loadHealthRef.current();
				} else if (event.kind === "canon.updated") {
					onCanonUpdatedRef.current?.();
				}
			},
			[storyId],
		),
		storyId.length > 0,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: dockTick 只用来触发重新读取
	useEffect(() => {
		let active = true;
		let timer: number | undefined;
		let initialDone = false;
		const schedule = (delay: number) => {
			if (!active || sseActive) return;
			if (timer !== undefined) window.clearTimeout(timer);
			timer = window.setTimeout(load, delay);
		};
		const load = () => {
			if (typeof document !== "undefined" && document.hidden) {
				schedule(30_000);
				return;
			}
			const fetcher =
				!initialDone && consumeInitialHealthRef.current !== undefined
					? consumeInitialHealthRef.current()
					: api.getBackgroundHealth(storyId);
			initialDone = true;
			void fetcher
				.then((value) => {
					if (!active) return;
					setBackgroundHealth(value);
					const bgActive = value.pendingCount > 0 || value.runningCount > 0;
					if (prevBgActiveRef.current && !bgActive) {
						settledRefreshRef.current();
					}
					prevBgActiveRef.current = bgActive;
					schedule(bgActive ? 8_000 : 30_000);
				})
				.catch(() => {
					if (active) {
						schedule(30_000);
					}
				});
		};
		loadHealthRef.current = load;
		load();
		return () => {
			active = false;
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [storyId, dockTick, sseActive]);

	// 输入台会随选项和「⋯」展开变高。把实际高度写进 CSS 变量，正文留白与滚动定位跟着变，
	// 滚到底时最后几行不会被浮层盖住。
	useEffect(() => {
		const cmp = cmpRef.current;
		const sheet = sheetRef.current;
		if (cmp === null || sheet === null) return;
		const sync = () => {
			sheet.style.setProperty("--cmp-h", `${cmp.offsetHeight}px`);
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(cmp);
		return () => observer.disconnect();
	}, [cmpRef, sheetRef]);

	useEffect(() => {
		const onSandboxRefresh = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				reloadSandbox();
				reloadStoryPlugins();
			}
		};
		const onFloorsMutated = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				void refresh();
			}
		};
		const onComposerAction = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					readonly storyId?: string;
					readonly kind?: "fillInput" | "sendMessage";
					readonly text?: string;
				}>
			).detail;
			if (!detail || detail.storyId !== storyId || !detail.text) return;
			if (detail.kind === "fillInput") {
				composerHandlerRef.current.setText(detail.text);
			} else if (detail.kind === "sendMessage") {
				composerHandlerRef.current.send(detail.text, null);
			}
		};
		const onCloseMobileDock = () => setDockOpen(false);
		const offStoryMutated = onStoryMutated(storyId, refresh);
		window.addEventListener("dramaticer:sandbox-refresh", onSandboxRefresh);
		window.addEventListener("dramaticer:floors-mutated", onFloorsMutated);
		window.addEventListener(
			"dramaticer:sandbox-state-mutated",
			onFloorsMutated,
		);
		window.addEventListener(
			"dramaticer:sandbox-composer-action",
			onComposerAction,
		);
		window.addEventListener("dramaticer:close-mobile-dock", onCloseMobileDock);
		return () => {
			offStoryMutated();
			window.removeEventListener(
				"dramaticer:sandbox-refresh",
				onSandboxRefresh,
			);
			window.removeEventListener("dramaticer:floors-mutated", onFloorsMutated);
			window.removeEventListener(
				"dramaticer:sandbox-state-mutated",
				onFloorsMutated,
			);
			window.removeEventListener(
				"dramaticer:sandbox-composer-action",
				onComposerAction,
			);
			window.removeEventListener(
				"dramaticer:close-mobile-dock",
				onCloseMobileDock,
			);
		};
	}, [
		storyId,
		reloadSandbox,
		reloadStoryPlugins,
		refresh,
		setDockOpen,
		composerHandlerRef,
	]);

	useOverlayEscape(
		"play-mobile-dock",
		active && dockOpen && contextNodeId === null,
		() => setDockOpen(false),
		"drawer",
	);

	// 从抽屉里跳到某一楼时，抽屉让开。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在目标楼层变化时收起
	useEffect(() => {
		setDockOpen(false);
	}, [focusNode]);

	usePaletteCommands(
		useCallback(
			() =>
				active
					? [
							{
								label: "继续生成",
								run: () =>
									composerHandlerRef.current.send(PUSH_TURN_TEXT, "advance"),
							},
							{ label: "查看上下文", run: () => openContextFull(lastId) },
							{
								label: notesOn ? "关掉批注" : "打开批注",
								run: () => setNotesOn((v) => !v),
							},
							...(visualStageEnabled
								? [
										{
											label: stageModeOpen ? "关闭舞台模式" : "打开舞台模式",
											run: () => setStageModeOpen((v) => !v),
										},
									]
								: []),
						]
					: [],
			[
				active,
				openContextFull,
				lastId,
				notesOn,
				visualStageEnabled,
				stageModeOpen,
				setNotesOn,
				setStageModeOpen,
				composerHandlerRef,
			],
		),
	);

	useEffect(() => {
		try {
			localStorage.setItem(
				"dramaticer.stageMode",
				stageModeOpen ? "on" : "off",
			);
		} catch {
			// 隐私模式忽略。
		}
	}, [stageModeOpen]);

	useEffect(() => {
		try {
			localStorage.setItem("dramaticer.notes", notesOn ? "on" : "off");
		} catch {
			// 隐私模式下存不了，只影响下次打开时的默认值。
		}
	}, [notesOn]);

	return { backgroundHealth };
}
