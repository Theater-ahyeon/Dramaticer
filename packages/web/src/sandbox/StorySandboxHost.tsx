import {
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBackgroundGenerateRequest,
	type SandboxBridgeCapability,
	type SandboxFloorsMutateRequest,
	type SandboxFloorsMutateResult,
	type SandboxPromptInjectRequest,
	type SandboxPromptUninjectRequest,
	type StorySandboxHostBootstrapView,
	type StorySandboxView,
	assertSandboxBridgeCapabilityAllowed,
	isHighPrivilegeSandboxCapability,
	resolveSandboxBridgeCapabilities,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { ImageZoom } from "../components/chat/ImageZoom";
import { useOverlay, useOverlayStack } from "../lib/overlay-stack";
import { onThemeChange } from "../lib/stage";
import { useToast } from "../lib/toast";
import { partitionPublicAssetSuggestions } from "./CardFrontendBanner";
import {
	SandboxSettingsLink,
	StorySandboxBar,
	StorySandboxDiagnostics,
} from "./StorySandboxChrome";
import "./StorySandboxHost.css";
import {
	FLOOR_SANDBOX_ATTRIBUTES,
	MAX_FLOOR_BRIDGE_TEXT,
	buildFloorSandboxDocument,
	extractRejectedRequestId,
	normalizeOverlayDescriptors,
	parseFloorSandboxMessage,
	readFloorSandboxTheme,
} from "./floor-sandbox";
import { dispatchSandboxCryptoRequest } from "./sandbox-crypto-bridge";
import {
	type SandboxDiagnosticItem,
	appendSandboxDiagnostic,
	diagnoseSandboxCapabilityDenied,
	diagnoseSandboxRuntimeError,
	diagnoseSandboxViolation,
} from "./sandbox-diagnostics";
import { useInlineSlotPortalSync } from "./sandbox-floor-slot";
import { createSandboxSlashDispatcher } from "./sandbox-slash-bridge";
import {
	MAX_EVENT_LOOP_DEPTH,
	type StorySandboxEventBus,
	createFrameTokenBucket,
	sanitizeSandboxEventDepth,
} from "./story-event-bus";
import {
	StorySandboxContextProvider,
	notifyStorySandboxRefresh,
	useStorySandboxHost,
} from "./story-sandbox-context";
import {
	createSandboxToastForwarder,
	notifySandboxStateMutated,
	subscribeSandboxLiveSync,
} from "./story-sandbox-sync";

interface PendingStorageOp {
	readonly scope: "local" | "session";
	readonly op: "set" | "remove" | "clear";
	readonly key?: string;
	readonly value?: string;
}

export interface SandboxHeadCasState {
	readonly headNodeId: string | null;
	readonly headRevision: number;
}

export interface StorySandboxHeadControllerOptions {
	readonly storyId: string;
	readonly hostFrameId: string;
	readonly initialHead: SandboxHeadCasState;
	readonly eventBus: StorySandboxEventBus;
	readonly fetchHostBootstrap: (
		storyId: string,
	) => Promise<SandboxHeadCasState>;
	readonly mutateSandboxFloors: (
		storyId: string,
		request: SandboxFloorsMutateRequest,
	) => Promise<SandboxFloorsMutateResult>;
	readonly onFloorMutated: () => void;
	readonly subscribeFloorsMutated?: (handler: () => void) => () => void;
}

export function createStorySandboxHeadController(
	options: StorySandboxHeadControllerOptions,
) {
	let head: SandboxHeadCasState = { ...options.initialHead };
	let syncPromise: Promise<void> | null = null;
	let mutateQueue: Promise<unknown> = Promise.resolve();
	let selfMutating = false;
	let disposed = false;

	const syncFromServer = (): Promise<void> => {
		const promise = options
			.fetchHostBootstrap(options.storyId)
			.then((view) => {
				if (disposed) return;
				head = {
					headNodeId: view.headNodeId,
					headRevision: view.headRevision,
				};
			})
			.catch(() => {})
			.finally(() => {
				if (syncPromise === promise) {
					syncPromise = null;
				}
			});
		syncPromise = promise;
		return promise;
	};

	const unsubBus = options.eventBus.subscribe((eventName, _payload, meta) => {
		if (meta.sourceFrameId === options.hostFrameId) return;
		if (
			eventName === "floor:added" ||
			eventName === "floor:updated" ||
			eventName === "branch:switched"
		) {
			void syncFromServer();
		}
	});

	const unsubWindow = options.subscribeFloorsMutated
		? options.subscribeFloorsMutated(() => {
				if (selfMutating) return;
				void syncFromServer();
			})
		: () => {};

	return {
		getHead: (): SandboxHeadCasState => head,
		syncHead: (nextHead: SandboxHeadCasState): void => {
			if (!disposed) {
				head = { ...nextHead };
			}
		},
		awaitHead: async (): Promise<SandboxHeadCasState> => {
			if (syncPromise !== null) {
				await syncPromise;
			}
			return head;
		},
		mutateFloors: (
			renderer: string,
			operations: SandboxFloorsMutateRequest["operations"],
		): Promise<SandboxFloorsMutateResult> => {
			const run = async (): Promise<SandboxFloorsMutateResult> => {
				if (syncPromise !== null) {
					await syncPromise;
				}
				try {
					const mutated = await options.mutateSandboxFloors(options.storyId, {
						renderer,
						expectedHeadId: head.headNodeId,
						expectedRevision: head.headRevision,
						operations,
					});
					head = {
						headNodeId: mutated.headNodeId,
						headRevision: mutated.headRevision,
					};
					selfMutating = true;
					try {
						options.onFloorMutated();
					} finally {
						selfMutating = false;
					}
					options.eventBus.emit(
						"floor:updated",
						{ floorsWindow: mutated.messages },
						{ sourceFrameId: options.hostFrameId },
					);
					return mutated;
				} catch (error) {
					void syncFromServer();
					throw error;
				}
			};
			const next = mutateQueue.then(run, run);
			mutateQueue = next.catch(() => {});
			return next;
		},
		dispose: (): void => {
			disposed = true;
			unsubBus();
			unsubWindow();
		},
	};
}

export function StorySandboxProvider({
	storyId,
	children,
}: {
	readonly storyId: string | null;
	readonly children: ReactNode;
}) {
	return (
		<StorySandboxContextProvider storyId={storyId}>
			{children}
			{storyId === null ? null : <StorySandboxHost storyId={storyId} />}
		</StorySandboxContextProvider>
	);
}

export interface StorySandboxHostProps {
	readonly storyId: string;
	readonly onSendMessage?: (text: string) => void;
	readonly onFillInput?: (text: string) => void;
}

export function StorySandboxHost({
	storyId,
	onSendMessage,
	onFillInput,
}: StorySandboxHostProps) {
	const {
		storyId: activeStoryId,
		openMode,
		hasVisibleUi,
		eventBus,
		reloadTick,
		closeHost,
		setViewMode,
		disableSandbox,
		setOverlays,
		setScriptButtons,
		setChatSlots,
		setFloatingWidgets,
		chatSlots,
		inlineSlotElement,
		setStorageSnapshot,
		setHostEnabled,
		setHasVisibleUi,
		setDiagnosticCount,
		registerSlashExecutor,
		reloadHost,
		onFloorMutated,
	} = useStorySandboxHost();
	const toast = useToast();
	const isActiveStory = activeStoryId === storyId;

	const [bootstrap, setBootstrap] =
		useState<StorySandboxHostBootstrapView | null>(null);
	const [sandboxMeta, setSandboxMeta] = useState<StorySandboxView | null>(null);
	const [theme, setTheme] = useState(readFloorSandboxTheme);
	const [zoomed, setZoomed] = useState<string | null>(null);
	const [frameReady, setFrameReady] = useState(false);
	const [diagnostics, setDiagnostics] = useState<
		readonly SandboxDiagnosticItem[]
	>([]);
	const [actionBusyId, setActionBusyId] = useState<string | null>(null);

	const portalRef = useRef<HTMLDivElement | null>(null);
	const panelRef = useRef<HTMLElement | null>(null);
	const frameRef = useRef<HTMLIFrameElement | null>(null);
	const wasOpenRef = useRef(false);
	const prevFocusRef = useRef<HTMLElement | null>(null);
	const pendingOpsRef = useRef<PendingStorageOp[]>([]);
	const flushTimerRef = useRef<number | null>(null);

	const pushDiagnostic = useCallback((item: SandboxDiagnosticItem | null) => {
		if (item === null) return;
		setDiagnostics((previous) => appendSandboxDiagnostic(previous, item));
	}, []);

	useEffect(() => {
		setDiagnosticCount(diagnostics.length);
	}, [diagnostics.length, setDiagnosticCount]);

	const hostReady = isActiveStory && bootstrap?.enabled === true;
	const inlineSlotDocked =
		openMode === "closed" && inlineSlotElement !== null && chatSlots.length > 0;
	useInlineSlotPortalSync(
		portalRef,
		inlineSlotElement,
		hostReady && inlineSlotDocked,
	);

	// 收起且未停靠楼层槽位时为隐藏容器打上 inert，避免隐藏 iframe 抢占键盘 Tab 焦点环；开板时移入焦点，关板时归还。
	useEffect(() => {
		if (!hostReady) return;
		const el = portalRef.current;
		if (el !== null) {
			el.inert = openMode === "closed" && !inlineSlotDocked;
		}
		if (openMode === "closed") {
			if (wasOpenRef.current) {
				wasOpenRef.current = false;
				const prev = prevFocusRef.current;
				prevFocusRef.current = null;
				if (prev?.isConnected && typeof prev.focus === "function") {
					prev.focus({ preventScroll: true });
				}
			}
			return;
		}
		if (
			openMode !== "split" &&
			!wasOpenRef.current &&
			panelRef.current !== null
		) {
			wasOpenRef.current = true;
			if (typeof document !== "undefined") {
				const active = document.activeElement;
				prevFocusRef.current = active instanceof HTMLElement ? active : null;
			}
			panelRef.current.focus({ preventScroll: true });
		}
	}, [openMode, hostReady, inlineSlotDocked]);

	const overlayStack = useOverlayStack();
	const floating =
		isActiveStory &&
		openMode !== "closed" &&
		openMode !== "split" &&
		zoomed === null;
	useOverlay({ id: "story-sandbox-host", open: floating, onClose: closeHost });
	useEffect(() => {
		if (overlayStack || !floating) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.key !== "Escape")
				return;
			event.preventDefault();
			closeHost();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [floating, overlayStack, closeHost]);

	// 换故事、重新加载或离开故事路由时彻底重置状态与报错，绝不向其它页面残留。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换或离开故事时清零所有沙箱宿主状态
	useEffect(() => {
		pendingOpsRef.current = [];
		setFrameReady(false);
		setZoomed(null);
		setActionBusyId(null);
		setHasVisibleUi(false);
		if (!isActiveStory) {
			setDiagnostics([]);
			setBootstrap(null);
			setSandboxMeta(null);
		}
	}, [storyId, isActiveStory, reloadTick, setHasVisibleUi]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reloadTick 显式触发重新读取宿主配置
	useEffect(() => {
		if (!isActiveStory) return;
		let active = true;
		api
			.getStorySandboxHost(storyId)
			.then((view) => {
				if (!active) return;
				// 旧帧在配置请求期间仍能上报拒绝，随新配置一并切换诊断。
				setDiagnostics([]);
				setBootstrap(view);
				setHostEnabled(view.enabled);
				setStorageSnapshot(view.enabled ? view.storageSnapshot : null);
			})
			.catch(() => {
				if (!active) return;
				setDiagnostics([]);
				setBootstrap(null);
				setHostEnabled(false);
				setStorageSnapshot(null);
			});
		return () => {
			active = false;
		};
	}, [storyId, isActiveStory, reloadTick, setHostEnabled, setStorageSnapshot]);

	// 面板打开时懒加载沙箱摘要，用于在空界面状态下给出待允许外部资源一键引导。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 面板打开或重载时刷新一次沙箱域名摘要
	useEffect(() => {
		if (!isActiveStory || openMode === "closed") return;
		let active = true;
		api
			.getStorySandbox(storyId)
			.then((view) => {
				if (active) setSandboxMeta(view);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [storyId, isActiveStory, openMode, reloadTick]);

	useEffect(() => {
		const update = () => {
			const next = readFloorSandboxTheme();
			setTheme(next);
			frameRef.current?.contentWindow?.postMessage(
				{ type: "floor:theme", theme: next },
				"*",
			);
		};
		const stop = onThemeChange(update);
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		media.addEventListener("change", update);
		return () => {
			stop();
			media.removeEventListener("change", update);
		};
	}, []);

	const flushPendingStorage = useCallback(
		(useKeepalive = false) => {
			const ops = pendingOpsRef.current.splice(0);
			if (ops.length === 0) return;
			const targetUrl = `/api/stories/${encodeURIComponent(storyId)}/sandbox/storage`;
			for (const item of ops) {
				if (useKeepalive && typeof fetch === "function") {
					void fetch(targetUrl, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(item),
						keepalive: true,
					}).catch(() => {});
				} else {
					void api.mutateSandboxStorage(storyId, item).catch(() => {});
				}
			}
		},
		[storyId],
	);

	useEffect(() => {
		const onPageHide = () => flushPendingStorage(true);
		window.addEventListener("pagehide", onPageHide);
		return () => {
			window.removeEventListener("pagehide", onPageHide);
			if (flushTimerRef.current !== null) {
				window.clearTimeout(flushTimerRef.current);
				flushTimerRef.current = null;
			}
			flushPendingStorage(true);
		};
	}, [flushPendingStorage]);

	// 宿主消息总线与 13 能力桥分发
	useEffect(() => {
		if (!isActiveStory || bootstrap === null || !bootstrap.enabled) return;
		const frame = frameRef.current;
		if (frame === null) return;
		const hostFrameId = `story-host:${storyId}`;
		const unregister = eventBus.registerFrame(
			hostFrameId,
			() => frame.contentWindow,
		);
		const slashDispatcher = createSandboxSlashDispatcher(
			() => frame.contentWindow,
		);
		registerSlashExecutor(slashDispatcher.execute);
		const bucket = createFrameTokenBucket();
		const renderer = bootstrap.renderer ?? "st-helper-host";
		const granted = bootstrap.grantedCapabilities;
		const resolved = resolveSandboxBridgeCapabilities(
			bootstrap.permissions,
			granted,
		);
		const known = new Set<string>(SANDBOX_BRIDGE_CAPABILITIES);
		const allowedSet = new Set<SandboxBridgeCapability>(resolved);
		const headController = createStorySandboxHeadController({
			storyId,
			hostFrameId,
			initialHead: {
				headNodeId: bootstrap.headNodeId,
				headRevision: bootstrap.headRevision,
			},
			eventBus,
			fetchHostBootstrap: (id) => api.getStorySandboxHost(id),
			mutateSandboxFloors: (id, req) => api.mutateSandboxFloors(id, req),
			onFloorMutated,
			subscribeFloorsMutated: (handler) => {
				const onMutated = (event: Event) => {
					const detail = (event as CustomEvent<{ readonly storyId?: string }>)
						.detail;
					if (!detail?.storyId || detail.storyId === storyId) {
						handler();
					}
				};
				window.addEventListener("dramaticer:floors-mutated", onMutated);
				return () =>
					window.removeEventListener("dramaticer:floors-mutated", onMutated);
			},
		});

		const record = (
			kind: "bridge" | "network",
			target: string,
			reason: string,
		) => {
			void api
				.recordSandboxRejection(storyId, {
					nodeId: headController.getHead().headNodeId,
					renderer,
					kind,
					target,
					reason,
				})
				.catch(() => {});
		};

		const reply = (
			id: number,
			ok: boolean,
			value?: unknown,
			error?: string,
		) => {
			frame.contentWindow?.postMessage(
				ok
					? { type: "floor:bridge-result", id, ok: true, value }
					: { type: "floor:bridge-result", id, ok: false, error },
				"*",
			);
		};

		const forwardToast = createSandboxToastForwarder((text) => toast(text));
		const syncViewportHeight = () => {
			frame.contentWindow?.postMessage(
				{ type: "floor:viewport", height: window.innerHeight },
				"*",
			);
		};
		const onMessage = (event: MessageEvent): void => {
			if (event.source !== frame.contentWindow || event.origin !== "null") {
				return;
			}
			const msg = parseFloorSandboxMessage(event.data);
			if (msg === null) {
				const badId = extractRejectedRequestId(event.data);
				if (badId !== null)
					reply(badId, false, undefined, "沙箱请求载荷超限或格式非法");
				return;
			}
			if (msg.kind === "ready") {
				setFrameReady(true);
				syncViewportHeight();
				return;
			}
			if (msg.kind === "slash-result") {
				slashDispatcher.handleResult(msg.id, msg.ok, msg.value, msg.error);
				return;
			}
			if (msg.kind === "toast") {
				forwardToast(msg);
				return;
			}
			if (msg.kind === "script-buttons") {
				setScriptButtons(msg.buttons);
				return;
			}
			if (msg.kind === "chat-slot") {
				setChatSlots(msg.slots);
				return;
			}
			if (msg.kind === "floating-widgets") {
				setFloatingWidgets(msg.widgets);
				return;
			}
			if (msg.kind === "ui-mounted") {
				setHasVisibleUi(msg.mounted);
				return;
			}
			if (msg.kind === "runtime-error") {
				record("bridge", msg.scriptName || "script", msg.message);
				pushDiagnostic(diagnoseSandboxRuntimeError(msg));
				return;
			}
			if (msg.kind === "violation") {
				record(msg.rejection, msg.target, msg.reason);
				pushDiagnostic(diagnoseSandboxViolation(msg));
				return;
			}
			if (msg.kind === "storage-flush") {
				flushPendingStorage(true);
				return;
			}
			if (msg.kind === "crypto") {
				dispatchSandboxCryptoRequest(
					msg.id,
					msg.payload,
					() => bucket.consume(1),
					reply,
				);
				return;
			}
			if (msg.kind === "storage") {
				const op: PendingStorageOp = {
					scope: msg.scope,
					op: msg.op,
					...(msg.key !== undefined ? { key: msg.key } : {}),
					...(msg.value !== undefined ? { value: msg.value } : {}),
				};
				pendingOpsRef.current.push(op);
				eventBus.emit("storage:updated", op, { sourceFrameId: hostFrameId });
				if (flushTimerRef.current !== null) {
					window.clearTimeout(flushTimerRef.current);
				}
				flushTimerRef.current = window.setTimeout(() => {
					flushTimerRef.current = null;
					flushPendingStorage(false);
				}, 120);
				return;
			}
			if (msg.kind === "prompts") {
				if (!bucket.consume(1)) {
					const reason = "沙箱提示词注入调用过于频繁，已限流";
					reply(msg.id, false, undefined, reason);
					record("bridge", "prompts", reason);
					return;
				}
				void (async (): Promise<unknown> => {
					if (msg.op === "list") {
						return await api.getSandboxPrompts(storyId);
					}
					const body =
						typeof msg.payload === "object" && msg.payload !== null
							? (msg.payload as Record<string, unknown>)
							: {};
					if (msg.op === "inject") {
						const prompts = Array.isArray(body.prompts) ? body.prompts : [];
						const reqBody: SandboxPromptInjectRequest = {
							renderer,
							prompts: prompts as SandboxPromptInjectRequest["prompts"],
							...(typeof body.once === "boolean" ? { once: body.once } : {}),
						};
						return await api.injectSandboxPrompts(storyId, reqBody);
					}
					const reqBody: SandboxPromptUninjectRequest = {
						renderer,
						...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
					};
					return await api.uninjectSandboxPrompts(storyId, reqBody);
				})().then(
					(value) => reply(msg.id, true, value),
					(error: unknown) => {
						const reason =
							error instanceof Error ? error.message : String(error);
						reply(msg.id, false, undefined, reason);
						record("bridge", "prompts", reason);
					},
				);
				return;
			}
			if (msg.kind !== "bridge") return;
			if (!bucket.consume(1)) {
				const reason = "沙箱桥调用过于频繁，已限流";
				reply(msg.id, false, undefined, reason);
				record("bridge", msg.method, reason);
				return;
			}
			const { id, method, args } = msg;
			if (!known.has(method)) {
				const reason = `未知的交互桥方法：${method}`;
				reply(id, false, undefined, reason);
				record("bridge", method, reason);
				return;
			}
			const cap = method as SandboxBridgeCapability;
			if (!allowedSet.has(cap)) {
				const check = assertSandboxBridgeCapabilityAllowed(
					cap,
					bootstrap.permissions,
					granted,
				);
				const reason = !check.allowed
					? check.reason
					: isHighPrivilegeSandboxCapability(cap)
						? `高权限沙箱能力 ${cap} 默认关闭，尚未获得玩家显式授权`
						: `渲染器没有声明 ${cap} 权限`;
				reply(id, false, undefined, reason);
				record("bridge", method, reason);
				pushDiagnostic(diagnoseSandboxCapabilityDenied(cap));
				return;
			}

			void (async (): Promise<unknown> => {
				switch (cap) {
					case "overlay": {
						const next = normalizeOverlayDescriptors(args[0]);
						if (next.length === 0) throw new Error("overlay 描述不能为空");
						setOverlays(next);
						return next;
					}
					case "events": {
						const payload = args[0] as {
							readonly event?: string;
							readonly payload?: unknown;
							readonly depth?: unknown;
						};
						if (!payload || typeof payload.event !== "string") {
							throw new Error("events 调用缺少事件名");
						}
						const depth = sanitizeSandboxEventDepth(payload.depth);
						if (depth === null) {
							return {
								delivered: 0,
								droppedReason: `沙箱事件环路深度非法或超过上限（${MAX_EVENT_LOOP_DEPTH}）`,
							};
						}
						return eventBus.emit(payload.event, payload.payload, {
							sourceFrameId: hostFrameId,
							depth,
						});
					}
					case "storage": {
						return await api.getSandboxStorage(storyId);
					}
					case "readState": {
						const nodeId = (await headController.awaitHead()).headNodeId;
						if (nodeId === null) return null;
						const path = Array.isArray(args[0]) ? args[0].map(String) : [];
						const view = await api.readSandboxState(storyId, nodeId, path);
						return view.value;
					}
					case "writeState": {
						const nodeId = (await headController.awaitHead()).headNodeId;
						if (nodeId === null) throw new Error("当前没有可写入的楼层");
						const write = args[0] as {
							readonly path: readonly string[];
							readonly op: "set" | "delete";
							readonly value?: unknown;
						};
						const res = await api.writeSandboxState(storyId, {
							renderer,
							nodeId,
							write,
						});
						eventBus.emit(
							"state:changed",
							{ nodeId },
							{ sourceFrameId: hostFrameId },
						);
						notifySandboxStateMutated(storyId);
						return res;
					}
					case "readFloors": {
						const q =
							typeof args[0] === "object" && args[0] !== null
								? (args[0] as Record<string, unknown>)
								: {};
						return await api.getSandboxFloors(storyId, {
							...(typeof q.start === "number" ? { start: q.start } : {}),
							...(typeof q.end === "number" ? { end: q.end } : {}),
							...(typeof q.limit === "number" ? { limit: q.limit } : {}),
							...(q.includeSwipes === true ? { includeSwipes: true } : {}),
						});
					}
					case "mutateFloors": {
						const reqBody = args[0] as {
							readonly operations: readonly {
								readonly op: "set" | "create" | "delete";
								readonly message_id?: number;
								readonly message?: string;
								readonly is_hidden?: boolean;
								readonly swipe_id?: number;
								readonly role?: "user" | "assistant" | "system";
								readonly mode?: "hide" | "branch";
							}[];
						};
						return await headController.mutateFloors(
							renderer,
							reqBody.operations as never,
						);
					}
					case "readLore": {
						return await api.getSandboxLore(storyId);
					}
					case "writeLore": {
						const reqBody = args[0] as {
							readonly entries: readonly Record<string, unknown>[];
						};
						return await api.mutateSandboxLore(storyId, {
							renderer,
							entries: reqBody.entries as never,
						});
					}
					case "fillInput":
					case "sendMessage": {
						const text = typeof args[0] === "string" ? args[0].trim() : "";
						if (text === "" || text.length > MAX_FLOOR_BRIDGE_TEXT) {
							throw new Error(
								`消息长度必须在 1 到 ${MAX_FLOOR_BRIDGE_TEXT} 之间`,
							);
						}
						window.dispatchEvent(
							new CustomEvent("dramaticer:sandbox-composer-action", {
								detail: { storyId, kind: cap, text },
							}),
						);
						if (cap === "fillInput") onFillInput?.(text);
						else onSendMessage?.(text);
						return null;
					}
					case "openImage": {
						const src = typeof args[0] === "string" ? args[0].trim() : "";
						if (
							src.length === 0 ||
							src.length > 2_000 ||
							!/^(https?:\/\/|data:image\/|blob:|\/)/.test(src)
						) {
							throw new Error("图片地址只接受 http、data、blob 或站内路径");
						}
						setZoomed(src);
						return null;
					}
					case "backgroundGenerate": {
						const reqArg =
							typeof args[0] === "object" && args[0] !== null
								? (args[0] as Record<string, unknown>)
								: typeof args[0] === "string"
									? { prompt: args[0] }
									: {};
						const reqBody: SandboxBackgroundGenerateRequest = {
							renderer,
							...(reqArg.mode === "raw" ||
							reqArg.mode === "quiet" ||
							reqArg.mode === "generate"
								? { mode: reqArg.mode }
								: {}),
							...(typeof reqArg.prompt === "string"
								? { prompt: reqArg.prompt }
								: {}),
							...(typeof reqArg.systemPrompt === "string"
								? { systemPrompt: reqArg.systemPrompt }
								: {}),
							...(Array.isArray(reqArg.orderedPrompts)
								? {
										orderedPrompts:
											reqArg.orderedPrompts as SandboxBackgroundGenerateRequest["orderedPrompts"],
									}
								: {}),
							...(typeof reqArg.maxTokens === "number"
								? { maxTokens: reqArg.maxTokens }
								: {}),
						};
						return await api.generateSandboxBackground(storyId, reqBody);
					}
				}
			})().then(
				(value) => reply(id, true, value),
				(error: unknown) => {
					const reason = error instanceof Error ? error.message : String(error);
					reply(id, false, undefined, reason);
					record("bridge", method, reason);
				},
			);
		};

		const unsubLiveSync = subscribeSandboxLiveSync({
			storyId,
			getFrameWindow: () => frame.contentWindow,
			syncHead: headController.syncHead,
		});
		const onFocusWidget = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					readonly storyId?: string;
					readonly widgetId?: string;
				}>
			).detail;
			if (!detail?.widgetId || (detail.storyId && detail.storyId !== storyId)) {
				return;
			}
			frame.contentWindow?.postMessage(
				{ type: "host:focus-widget", widgetId: detail.widgetId },
				"*",
			);
		};
		window.addEventListener("message", onMessage);
		window.addEventListener("resize", syncViewportHeight);
		window.addEventListener("dramaticer:sandbox-focus-widget", onFocusWidget);
		return () => {
			registerSlashExecutor(null);
			slashDispatcher.dispose();
			unsubLiveSync();
			headController.dispose();
			unregister();
			window.removeEventListener("message", onMessage);
			window.removeEventListener("resize", syncViewportHeight);
			window.removeEventListener(
				"dramaticer:sandbox-focus-widget",
				onFocusWidget,
			);
		};
	}, [
		storyId,
		isActiveStory,
		bootstrap,
		eventBus,
		flushPendingStorage,
		onFillInput,
		onFloorMutated,
		onSendMessage,
		pushDiagnostic,
		setChatSlots,
		setFloatingWidgets,
		setHasVisibleUi,
		setOverlays,
		setScriptButtons,
		registerSlashExecutor,
		toast,
	]);

	const srcDoc = useMemo(() => {
		if (!isActiveStory || bootstrap === null || !bootstrap.enabled) return null;
		return buildFloorSandboxDocument({
			html: '<div id="st-host-root" class="st-card-ui"></div>',
			script: null,
			style: null,
			allowedDomainGroups: bootstrap.allowedDomainGroups,
			allowDynamicEval: bootstrap.allowDynamicEval === true,
			theme,
			permissions: bootstrap.permissions,
			bootNonce: bootstrap.bootNonce,
			vendorAssets: bootstrap.vendorAssetUrls,
			externalAssets: [
				...bootstrap.storyAssets.map((a) => ({ kind: a.kind, url: a.url })),
			],
			inlineScripts: bootstrap.inlineScripts,
			storageSnapshot: bootstrap.storageSnapshot,
		});
	}, [isActiveStory, bootstrap, theme]);

	const pendingPublicPartition = useMemo(
		() =>
			sandboxMeta === null
				? null
				: partitionPublicAssetSuggestions(
						sandboxMeta.detectedDomainSuggestions,
						sandboxMeta.allowedDomainGroups,
					),
		[sandboxMeta],
	);

	const runDiagnosticAction = async (
		busyId: string,
		fn: () => Promise<void>,
		successMessage: string,
	) => {
		if (actionBusyId !== null) return;
		setActionBusyId(busyId);
		try {
			await fn();
			notifyStorySandboxRefresh(storyId);
			reloadHost();
			toast(successMessage);
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error));
		} finally {
			setActionBusyId(null);
		}
	};

	const dismissDiagnostic = (id: string) => {
		setDiagnostics((prev) => prev.filter((item) => item.id !== id));
	};

	const portalTarget = typeof document !== "undefined" ? document.body : null;
	if (!isActiveStory || portalTarget === null || srcDoc === null) return null;

	const titlePrefix = hasVisibleUi ? "原卡界面" : "原卡面板";
	const panelTitle = bootstrap?.characterName
		? `${titlePrefix} · ${bootstrap.characterName}`
		: hasVisibleUi
			? "原卡界面"
			: "原卡交互面板";

	return createPortal(
		// biome-ignore lint/a11y/useKeyWithClickEvents: 遮罩点击关闭，键盘关闭已由 window 级 Escape 监听统一接管
		<div
			ref={portalRef}
			key={storyId}
			className={
				openMode !== "closed"
					? `story-sandbox-portal open ${openMode}`
					: inlineSlotDocked
						? "story-sandbox-portal inline-slot"
						: "story-sandbox-portal hidden"
			}
			data-testid="story-sandbox-host"
			data-inline-docked={inlineSlotDocked ? "true" : undefined}
			aria-hidden={openMode === "closed" && !inlineSlotDocked}
			onClick={(event) => {
				if (
					event.target === event.currentTarget &&
					openMode !== "closed" &&
					openMode !== "split"
				) {
					closeHost();
				}
			}}
		>
			<section
				ref={panelRef}
				tabIndex={-1}
				className="story-sandbox-panel"
				role={
					openMode === "closed"
						? undefined
						: openMode === "split"
							? "complementary"
							: "dialog"
				}
				aria-modal={
					openMode === "modal" || openMode === "fullscreen" ? true : undefined
				}
				aria-label={hasVisibleUi ? "原卡界面" : "原卡交互面板"}
			>
				{inlineSlotDocked ? null : (
					<StorySandboxBar
						storyId={storyId}
						panelTitle={panelTitle}
						hasVisibleUi={hasVisibleUi}
						openMode={openMode}
						onSetViewMode={setViewMode}
						onReload={reloadHost}
						onDisable={disableSandbox}
						onClose={closeHost}
					/>
				)}
				{openMode !== "closed" ? (
					<StorySandboxDiagnostics
						storyId={storyId}
						diagnostics={diagnostics}
						actionBusyId={actionBusyId}
						onRunAction={runDiagnosticAction}
						onReload={reloadHost}
						onCloseHost={closeHost}
						onDismiss={dismissDiagnostic}
					/>
				) : null}
				{openMode !== "closed" &&
				diagnostics.length === 0 &&
				frameReady &&
				!hasVisibleUi ? (
					<div
						className="story-sandbox-empty-hint"
						data-testid="story-sandbox-empty-hint"
					>
						<span>
							{pendingPublicPartition !== null &&
							pendingPublicPartition.pendingPublicCount > 0
								? `检测到 ${pendingPublicPartition.pendingPublicCount} 个外部资源尚未允许，可能影响界面显示。`
								: "原卡后台脚本已运行，当前没有独立主界面。"}
						</span>
						<div className="story-sandbox-diag-actions">
							{pendingPublicPartition !== null &&
							pendingPublicPartition.pendingPublicCount > 0 ? (
								<button
									type="button"
									className="next-btn"
									disabled={actionBusyId !== null}
									onClick={() =>
										void runDiagnosticAction(
											"trust-public",
											async () => {
												await api.trustSandboxPublicAssets(storyId, {
													enableSandbox: true,
												});
											},
											"已允许检测到的图片与脚本资源",
										)
									}
								>
									允许外部资源
								</button>
							) : null}
							<button
								type="button"
								className="next-btn next-btn-ghost"
								onClick={reloadHost}
							>
								重新加载
							</button>
							<SandboxSettingsLink storyId={storyId} onNavigate={closeHost} />
						</div>
					</div>
				) : null}
				<iframe
					ref={frameRef}
					title="故事级原卡交互沙箱"
					sandbox={FLOOR_SANDBOX_ATTRIBUTES}
					srcDoc={srcDoc}
				/>
			</section>
			{zoomed === null ? null : (
				<ImageZoom src={zoomed} onClose={() => setZoomed(null)} />
			)}
		</div>,
		portalTarget,
	);
}
