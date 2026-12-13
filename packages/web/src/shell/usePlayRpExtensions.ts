import type {
	NodeRegenerateRequest,
	StoryDockView,
	StoryGreetingsView,
	StoryPath,
	StoryPathNode,
	StorySettings,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AvatarPoseState } from "../features/companion/avatar-renderer";
import type { ToastTrigger } from "../lib/toast";
import { subscribeAppearanceErrors } from "./appearance";
import {
	type PlayActionContext,
	pushTreeHeadUndo,
	rerollLastFloorAction,
} from "./play-actions";

/** 汇总故事页高频 RP 扩展：开场白切换、带原因/自定义重写、剧场模式真名与头像、外观错误上报。 */
export function usePlayRpExtensions(input: {
	readonly storyId: string;
	readonly active: boolean;
	readonly nodes: readonly StoryPathNode[];
	readonly title: string;
	readonly settings: StorySettings | null;
	readonly dock: StoryDockView | null;
	readonly cast: readonly AvatarPoseState[];
	readonly actionCtx: PlayActionContext;
	readonly getPath: () => StoryPath | null;
	readonly getIsStreaming: () => boolean;
	readonly seedPath: (storyId: string, path: StoryPath) => void;
	readonly toast: ToastTrigger;
}) {
	const {
		storyId,
		active,
		nodes,
		title,
		settings,
		dock,
		cast,
		actionCtx,
		getPath,
		getIsStreaming,
		seedPath,
		toast,
	} = input;
	const [greetings, setGreetings] = useState<StoryGreetingsView | null>(null);
	const [greetingBusy, setGreetingBusy] = useState(false);

	useEffect(
		() =>
			subscribeAppearanceErrors((ev) => {
				toast(`外观持久化失败：${ev.message}`);
			}),
		[toast],
	);

	const isAtOpening = nodes.length === 1 && nodes[0]?.parentId === null;
	useEffect(() => {
		if (!active || !storyId || !isAtOpening) {
			setGreetings(null);
			return;
		}
		let cancelled = false;
		api
			.getGreetings(storyId)
			.then((view) => {
				if (!cancelled) setGreetings(view);
			})
			.catch((err) => {
				if (!cancelled) {
					setGreetings(null);
					toast(err instanceof Error ? err.message : "读取开场白列表失败");
				}
			});
		return () => {
			cancelled = true;
		};
	}, [active, isAtOpening, storyId, toast]);

	const handleChooseGreeting = useCallback(
		async (index: number) => {
			if (!storyId || greetingBusy || getIsStreaming()) return;
			const prevHead = getPath()?.headNodeId ?? null;
			setGreetingBusy(true);
			try {
				const res = await api.chooseGreeting(storyId, index);
				seedPath(storyId, res.path);
				setGreetings((prev) =>
					prev ? { ...prev, current: index, atOpening: true } : prev,
				);
				if (prevHead && prevHead !== res.node.id) {
					pushTreeHeadUndo(
						actionCtx,
						"切换开场白",
						prevHead,
						res.path.headRevision,
					);
				}
				toast(`已切换至第 ${index + 1} 条开场白`);
			} catch (err) {
				toast(err instanceof Error ? err.message : "切换开场白失败");
			} finally {
				setGreetingBusy(false);
			}
		},
		[
			actionCtx,
			getIsStreaming,
			getPath,
			greetingBusy,
			seedPath,
			storyId,
			toast,
		],
	);

	const handleRerollLast = useCallback(
		async (
			node: StoryPathNode,
			reason?: NodeRegenerateRequest["reason"],
			customReason?: string,
		) => {
			const custom = customReason?.trim() ?? "";
			if (custom.length > 0 && storyId) {
				const cur = getPath();
				const prevHead = cur?.headNodeId ?? null;
				try {
					const res = await api.correctNode(node.id, {
						quote: node.raw,
						instruction: custom,
						mode: "replace",
						range: { start: 0, end: node.raw.length },
						persistWill: true,
						...(prevHead ? { expectedHeadId: prevHead } : {}),
						...(cur?.headRevision === undefined
							? {}
							: { expectedRevision: cur.headRevision }),
					});
					seedPath(storyId, res.path);
					if (prevHead) {
						pushTreeHeadUndo(
							actionCtx,
							"按自定义原因重写",
							prevHead,
							res.path.headRevision,
						);
					}
					toast(`已按自定义原因重写：${custom}`);
				} catch (err) {
					toast(err instanceof Error ? err.message : "自定义重写失败");
				}
				return;
			}
			await rerollLastFloorAction(actionCtx, node, reason);
		},
		[actionCtx, getPath, seedPath, storyId, toast],
	);

	const assistantName = useMemo(
		() =>
			settings?.cardName?.trim() ||
			cast[0]?.name ||
			dock?.present[0]?.name ||
			title ||
			"叙事",
		[settings?.cardName, cast, dock?.present, title],
	);

	const speakerAvatars = useMemo(() => {
		const map = new Map<string, string>();
		for (const actor of cast) {
			if (actor.spriteUrl) map.set(actor.name, actor.spriteUrl);
		}
		return map;
	}, [cast]);

	const assistantAvatarUrl = useMemo(
		() => cast[0]?.spriteUrl ?? (storyId ? api.storyCoverUrl(storyId) : null),
		[storyId, cast],
	);

	return {
		greetings,
		greetingBusy,
		handleChooseGreeting,
		handleRerollLast,
		assistantName,
		assistantAvatarUrl,
		speakerAvatars,
	};
}
