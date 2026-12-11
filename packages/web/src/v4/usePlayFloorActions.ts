import type {
	BackgroundHealthView,
	ImageWorkflowsView,
	ReplayMode,
	SceneControlRequest,
	StoryPathNode,
	StorySettings,
} from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, isCasConflictApiError } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { notifySandboxLiveSync } from "../sandbox/story-sandbox-sync";
import type { Mode, Step } from "./play-session-types";
import { PUSH_TURN_TEXT } from "./push";
import { switchStoryTurnMode } from "./turn-mode";
import { errorText } from "./ui";
import { useServerEvents } from "./useServerEvents";

export interface PlayCasGuard {
	readonly expectedHeadId?: string;
	readonly expectedRevision?: number;
}

/** 游玩页楼层操作动作（场景控制、分支切换、候选/编辑、后台重放、生图整理、写法切换、原著推进）。 */
export function usePlayFloorActions(input: {
	readonly storyId: string;
	readonly nodes: readonly StoryPathNode[];
	readonly lastAssistantId: string | undefined;
	readonly lastId: string | null;
	readonly headNodeId: string | null;
	readonly casGuard: () => PlayCasGuard;
	readonly refresh: () => Promise<void>;
	readonly reloadPath: () => Promise<void>;
	readonly reloadCanon: () => void;
	readonly ensureTree?: () => void;
	readonly settingsData: StorySettings | null;
	readonly planModeEnabled: boolean;
	readonly imageWorkflowsData: ImageWorkflowsView | null;
	readonly backgroundHealth: BackgroundHealthView | null;
	readonly mode: Mode;
	readonly setMode: (next: Mode) => void;
	readonly step: Step;
	readonly sendTurn: (text: string, step: Step | null) => void;
	readonly retryNode?: (userNodeId: string) => void;
	readonly toast: (
		message: string,
		action?: { readonly label: string; readonly onClick: () => void },
	) => void;
}) {
	const {
		storyId,
		nodes,
		lastAssistantId,
		lastId,
		headNodeId,
		casGuard,
		refresh,
		reloadPath,
		reloadCanon,
		ensureTree,
		settingsData,
		planModeEnabled,
		imageWorkflowsData,
		backgroundHealth,
		mode,
		setMode,
		step,
		sendTurn,
		retryNode,
		toast,
	} = input;

	const sandboxHost = useStorySandboxHost();
	const mutatingRef = useRef(false);
	const modeReqRef = useRef(0);
	const confirmedReqIdRef = useRef(0);
	const confirmedModeRef = useRef<Mode>("fast");

	const [organizing, setOrganizing] = useState<ReadonlySet<string>>(new Set());
	const [imageHint, setImageHint] = useState<{
		readonly nodeId: string;
		readonly text: string;
	} | null>(null);
	const [replayBusy, setReplayBusy] = useState(false);
	const [replayNotice, setReplayNotice] = useState<{
		readonly kind: "conflict" | "no-client";
		readonly message: string;
	} | null>(null);

	useEffect(() => {
		const stored = settingsData?.turnMode;
		if (stored !== undefined) {
			const effective = !planModeEnabled && stored === "plan" ? "fast" : stored;
			confirmedModeRef.current = effective;
			setMode(effective);
		}
	}, [settingsData, planModeEnabled, setMode]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时重置写法请求计数与画面整理提示
	useEffect(() => {
		modeReqRef.current += 1;
		confirmedReqIdRef.current = modeReqRef.current;
		confirmedModeRef.current = "fast";
		setOrganizing(new Set());
		setImageHint(null);
		setReplayNotice(null);
	}, [storyId]);

	const imagesWorking = nodes.some((node) =>
		node.images.some(
			(image) => image.status === "pending" || image.status === "running",
		),
	);
	const sseActive = useServerEvents(
		storyId || null,
		(event) => {
			if (
				(event.storyId === undefined ||
					event.storyId === null ||
					event.storyId === storyId) &&
				(event.kind === "jobs.updated" || event.kind === "story.updated")
			) {
				void reloadPath();
			}
		},
		imagesWorking || organizing.size > 0,
	);
	useEffect(() => {
		if ((!imagesWorking && organizing.size === 0) || sseActive) return;
		const timer = setInterval(() => void reloadPath(), 15_000);
		return () => clearInterval(timer);
	}, [imagesWorking, organizing.size, sseActive, reloadPath]);

	useEffect(() => {
		if (organizing.size === 0) return;
		const arrived = nodes.filter(
			(node) => organizing.has(node.id) && node.images.length > 0,
		);
		if (arrived.length === 0) return;
		setOrganizing((previous) => {
			const next = new Set(previous);
			for (const node of arrived) next.delete(node.id);
			return next;
		});
	}, [nodes, organizing]);

	// 整理可能一张图都没给出；不要让轮询一直跑下去。
	useEffect(() => {
		if (organizing.size === 0) return;
		const timer = setTimeout(() => setOrganizing(new Set()), 45_000);
		return () => clearTimeout(timer);
	}, [organizing]);

	const notifyActionError = (error: unknown) => {
		if (isCasConflictApiError(error)) {
			toast("分支版本已变化，已自动刷新最新分支");
			void refresh();
			return;
		}
		toast(errorText(error));
	};

	const organizeImages = (nodeId: string) => {
		const config = settingsData?.imageConfig;
		if (config === undefined) return;
		if (config.mode === "off") {
			setImageHint({
				nodeId,
				text: "生图模式已关闭；先在故事设置的「生图」里开启。",
			});
			return;
		}
		const workflowId = config.workflowId.trim();
		const ready = (imageWorkflowsData?.workflows ?? []).some(
			(workflow) => workflow.id === workflowId,
		);
		if (workflowId === "" || !ready) {
			setImageHint({
				nodeId,
				text: "还没有可用的生图模板；先在故事设置的「功能 · 视觉舞台」里选择生图模板。",
			});
			return;
		}
		setImageHint(null);
		setOrganizing((previous) => new Set(previous).add(nodeId));
		api
			.organizeNodeImages(storyId, nodeId)
			.then(() => toast("已排入后台画面整理"))
			.catch((error: unknown) => {
				setOrganizing((previous) => {
					const next = new Set(previous);
					next.delete(nodeId);
					return next;
				});
				toast(errorText(error));
			});
	};

	const sceneControl = async (request: SceneControlRequest, done: string) => {
		if (lastAssistantId === undefined) return;
		try {
			await api.sceneControl(lastAssistantId, request);
			toast(done);
			sandboxHost.eventBus.emit("floor:updated", { nodeId: lastAssistantId });
			void refresh();
		} catch (error) {
			toast(errorText(error));
		}
	};

	const branchHere = async (nodeId: string, no: number | undefined) => {
		if (mutatingRef.current) return;
		mutatingRef.current = true;
		const previousHead = headNodeId;
		try {
			await api.setHead(storyId, nodeId, casGuard());
			toast(
				`已回到第 ${no ?? "?"} 楼`,
				previousHead !== null && previousHead !== nodeId
					? {
							label: "返回原分支",
							onClick: () => {
								void api
									.setHead(storyId, previousHead)
									.then(() => {
										toast("已返回原分支");
										void refresh();
									})
									.catch((err: unknown) => toast(errorText(err)));
							},
						}
					: undefined,
			);
			sandboxHost.eventBus.emit("branch:switched", { headNodeId: nodeId });
			notifySandboxLiveSync({
				storyId,
				kind: "branch-switched",
				nodeId,
			});
			ensureTree?.();
			void refresh();
		} catch (error) {
			notifyActionError(error);
		} finally {
			mutatingRef.current = false;
		}
	};

	const switchBranch = async (leafId: string) => {
		if (leafId === "" || mutatingRef.current) return;
		mutatingRef.current = true;
		const previousHead = headNodeId;
		try {
			await api.setHead(storyId, leafId, casGuard());
			sandboxHost.eventBus.emit("branch:switched", { headNodeId: leafId });
			notifySandboxLiveSync({
				storyId,
				kind: "branch-switched",
				nodeId: leafId,
			});
			void refresh();
			if (previousHead !== null && previousHead !== leafId) {
				toast("已切换分支", {
					label: "返回原分支",
					onClick: () => {
						void api
							.setHead(storyId, previousHead)
							.then(() => {
								toast("已返回原分支");
								void refresh();
							})
							.catch((err: unknown) => toast(errorText(err)));
					},
				});
			}
		} catch (error) {
			notifyActionError(error);
		} finally {
			mutatingRef.current = false;
		}
	};

	const replayBackground = async (
		replayMode: ReplayMode,
		startNodeId?: string,
	) => {
		const target =
			startNodeId ??
			backgroundHealth?.failedNodeId ??
			lastId ??
			nodes[0]?.id ??
			null;
		if (target === null || replayBusy) return;
		setReplayBusy(true);
		setReplayNotice(null);
		try {
			const result = await api.replayBackground(storyId, {
				startNodeId: target,
				mode: replayMode,
				...casGuard(),
			});
			if (result.status === "committed") {
				toast(
					replayMode === "deterministic"
						? `已完成重新计算（${result.recomputedNodes} 楼）`
						: `已完成后台重放（${result.recomputedNodes} 楼）`,
				);
			} else {
				toast(result.error ?? "后台重放失败");
			}
			void refresh();
		} catch (error) {
			if (error instanceof ApiError && error.status === 409) {
				setReplayNotice({
					kind: "conflict",
					message: "后台重放或正文生成正在进行，请等待当前任务完成后再试。",
				});
			} else if (
				error instanceof ApiError &&
				error.body.code === "bad_request" &&
				error.body.message.includes("没有可用的后台模型")
			) {
				setReplayNotice({
					kind: "no-client",
					message:
						"后台重放需要可用的模型，请在设置中配置 background 或 settler 角色。",
				});
			} else {
				notifyActionError(error);
			}
		} finally {
			setReplayBusy(false);
		}
	};

	const createSwipeCandidate = async (
		nodeId: string,
		rawText: string,
	): Promise<boolean> => {
		try {
			await api.swipeNode(nodeId, { text: rawText, ...casGuard() });
			toast("已新增候选");
			sandboxHost.eventBus.emit("floor:updated", { nodeId });
			notifySandboxLiveSync({ storyId, kind: "settled", nodeId });
			ensureTree?.();
			void refresh();
			return true;
		} catch (error) {
			notifyActionError(error);
			return false;
		}
	};

	const editNodeCandidate = async (
		nodeId: string,
		rawText: string,
		options?: { readonly regenerateAfter?: boolean },
	): Promise<boolean> => {
		try {
			const res = await api.editNode(nodeId, { text: rawText, ...casGuard() });
			const regen =
				options?.regenerateAfter === true &&
				res.node.role === "user" &&
				retryNode !== undefined;
			toast(regen ? "已保存修改，正在重新生成回复…" : "已保存编辑版本");
			sandboxHost.eventBus.emit("floor:updated", { nodeId: res.node.id });
			notifySandboxLiveSync({ storyId, kind: "settled", nodeId: res.node.id });
			ensureTree?.();
			await refresh();
			if (regen) {
				retryNode(res.node.id);
			}
			return true;
		} catch (error) {
			notifyActionError(error);
			return false;
		}
	};

	const changeMode = async (value: Mode) => {
		const reqId = ++modeReqRef.current;
		await switchStoryTurnMode({
			storyId,
			next: value,
			current: mode,
			previous: confirmedModeRef.current,
			getRollbackMode: () => confirmedModeRef.current,
			onConfirmed: (confirmed) => {
				if (reqId >= confirmedReqIdRef.current) {
					confirmedReqIdRef.current = reqId;
					confirmedModeRef.current = confirmed;
				}
			},
			setMode,
			updateSettings: (id, update) => api.updateSettings(id, update),
			onError: (error) => toast(errorText(error)),
			isLatest: () => reqId === modeReqRef.current,
		});
	};

	const advanceCanon = async (count: number) => {
		try {
			await api.advanceCanon(storyId, count);
			reloadCanon();
			sendTurn(PUSH_TURN_TEXT, step);
		} catch (error) {
			toast(errorText(error));
		}
	};

	const jumpCanon = async (eventIdText: string): Promise<boolean> => {
		const eventId = Number(eventIdText);
		if (!Number.isInteger(eventId) || eventId < 1) return false;
		try {
			await api.startCanonFromHere(storyId, { eventId });
			toast("已从这里开始");
			void refresh();
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		}
	};

	return {
		organizing,
		imageHint,
		replayBusy,
		replayNotice,
		dismissReplayNotice: () => setReplayNotice(null),
		organizeImages,
		sceneControl,
		branchHere,
		switchBranch,
		replayBackground,
		createSwipeCandidate,
		editNodeCandidate,
		changeMode,
		advanceCanon,
		jumpCanon,
	};
}
