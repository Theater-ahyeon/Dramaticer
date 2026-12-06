import {
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBridgeCapability,
	assertSandboxBridgeCapabilityAllowed,
	isHighPrivilegeSandboxCapability,
	resolveSandboxBridgeCapabilities,
} from "@dramaticer/core/sandbox";
import type {
	SandboxBackgroundGenerateRequest,
	SandboxFloorsMutateRequest,
	SandboxFloorsMutateResult,
	SandboxPromptInjectRequest,
	SandboxPromptUninjectRequest,
	StorySandboxHostBootstrapView,
	StorySandboxView,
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
import { Link, useInRouterContext } from "react-router-dom";
import { api } from "../api";
import { ImageZoom } from "../components/chat/ImageZoom";
import { onThemeChange } from "../v4/stage";
import { useToast } from "../v4/ui";
import { partitionPublicAssetSuggestions } from "./CardFrontendBanner";
import "./StorySandboxHost.css";
import {
	FLOOR_SANDBOX_ATTRIBUTES,
	MAX_FLOOR_BRIDGE_TEXT,
	buildFloorSandboxDocument,
	normalizeOverlayDescriptors,
	parseFloorSandboxMessage,
	readFloorSandboxTheme,
} from "./floor-sandbox";
import {
	type SandboxDiagnosticItem,
	appendSandboxDiagnostic,
	diagnoseSandboxCapabilityDenied,
	diagnoseSandboxRuntimeError,
	diagnoseSandboxViolation,
} from "./sandbox-diagnostics";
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

function SandboxSettingsLink({
	storyId,
	label = "权限设置",
	onNavigate,
}: {
	readonly storyId: string;
	readonly label?: string;
	readonly onNavigate: () => void;
}) {
	const inRouter = useInRouterContext();
	const target = `/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`;
	if (inRouter) {
		return (
			<Link to={target} className="btn ghost sm" onClick={onNavigate}>
				{label}
			</Link>
		);
	}
	return (
		<a href={target} className="btn ghost sm" onClick={onNavigate}>
			{label}
		</a>
	);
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

export function StorySandboxHost({ storyId }: { readonly storyId: string }) {
	const {
		storyId: activeStoryId,
		openMode,
		preferMode,
		hasVisibleUi,
		eventBus,
		reloadTick,
		closeHost,
		toggleMode,
		toggleFullscreen,
		disableSandbox,
		setOverlays,
		setHostEnabled,
		setHasVisibleUi,
		setDiagnosticCount,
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
	const [confirmDisable, setConfirmDisable] = useState(false);
	const [confirmDynamicEval, setConfirmDynamicEval] = useState(false);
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

	// 收起面板时为隐藏容器打上 inert，避免隐藏 iframe 抢占键盘 Tab 焦点环；开板时将焦点移入面板，关板时归还焦点。
	useEffect(() => {
		if (!hostReady) return;
		const el = portalRef.current;
		if (el !== null) {
			el.inert = openMode === "closed";
		}
		if (openMode === "closed") {
			setConfirmDisable(false);
			setConfirmDynamicEval(false);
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
		if (!wasOpenRef.current && panelRef.current !== null) {
			wasOpenRef.current = true;
			if (typeof document !== "undefined") {
				const active = document.activeElement;
				prevFocusRef.current = active instanceof HTMLElement ? active : null;
			}
			panelRef.current.focus({ preventScroll: true });
		}
	}, [openMode, hostReady]);

	// window 级监听 Esc 关闭弹窗/抽屉/全屏，避免焦点落在顶栏或其他区域时 Esc 失效。
	useEffect(() => {
		if (!isActiveStory || openMode === "closed" || zoomed !== null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			closeHost();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isActiveStory, openMode, zoomed, closeHost]);

	// 换故事、重新加载或离开故事路由时彻底重置状态与报错，绝不向其它页面残留。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换或离开故事时清零所有沙箱宿主状态
	useEffect(() => {
		pendingOpsRef.current = [];
		setFrameReady(false);
		setDiagnostics([]);
		setZoomed(null);
		setConfirmDisable(false);
		setConfirmDynamicEval(false);
		setActionBusyId(null);
		setHasVisibleUi(false);
		if (!isActiveStory) {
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
				setBootstrap(view);
				setHostEnabled(view.enabled);
			})
			.catch(() => {
				if (!active) return;
				setBootstrap(null);
				setHostEnabled(false);
			});
		return () => {
			active = false;
		};
	}, [storyId, isActiveStory, reloadTick, setHostEnabled]);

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

		const onMessage = (event: MessageEvent): void => {
			if (event.source !== frame.contentWindow || event.origin !== "null") {
				return;
			}
			const msg = parseFloorSandboxMessage(event.data);
			if (msg === null) return;
			if (msg.kind === "ready") {
				setFrameReady(true);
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

		window.addEventListener("message", onMessage);
		return () => {
			headController.dispose();
			unregister();
			window.removeEventListener("message", onMessage);
		};
	}, [
		storyId,
		isActiveStory,
		bootstrap,
		eventBus,
		flushPendingStorage,
		onFloorMutated,
		pushDiagnostic,
		setHasVisibleUi,
		setOverlays,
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
			setConfirmDynamicEval(false);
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
				openMode === "closed"
					? "story-sandbox-portal hidden"
					: `story-sandbox-portal open ${openMode}`
			}
			data-testid="story-sandbox-host"
			aria-hidden={openMode === "closed"}
			onClick={(event) => {
				if (event.target === event.currentTarget && openMode !== "closed") {
					closeHost();
				}
			}}
		>
			<section
				ref={panelRef}
				tabIndex={-1}
				className="story-sandbox-panel"
				role={openMode === "closed" ? undefined : "dialog"}
				aria-modal={
					openMode === "modal" || openMode === "fullscreen" ? true : undefined
				}
				aria-label={hasVisibleUi ? "原卡界面" : "原卡交互面板"}
			>
				<header className="story-sandbox-bar">
					<strong className="story-sandbox-title">
						<span>{panelTitle}</span>
						{hasVisibleUi ? (
							<span className="story-sandbox-ui-badge">已挂载</span>
						) : null}
					</strong>
					<div className="story-sandbox-bar-actions">
						<button type="button" className="btn ghost sm" onClick={toggleMode}>
							{preferMode === "modal" ? "抽屉视图" : "弹窗视图"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={toggleFullscreen}
						>
							{openMode === "fullscreen" ? "退出全屏" : "全屏"}
						</button>
						{confirmDisable ? (
							<span className="story-sandbox-confirm">
								<button
									type="button"
									className="btn sm danger"
									onClick={() => {
										setConfirmDisable(false);
										void disableSandbox();
									}}
								>
									确认停用
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setConfirmDisable(false)}
								>
									取消
								</button>
							</span>
						) : (
							<button
								type="button"
								className="btn ghost sm danger"
								onClick={() => setConfirmDisable(true)}
							>
								停用原卡前端
							</button>
						)}
						<button type="button" className="btn sm" onClick={closeHost}>
							收起
						</button>
					</div>
				</header>
				{openMode !== "closed" && diagnostics.length > 0 ? (
					<div
						className="story-sandbox-diag"
						data-testid="story-sandbox-diagnostics"
					>
						{diagnostics.map((item) => (
							<div
								key={item.id}
								className={
									item.kind === "csp-eval" || item.kind === "runtime-error"
										? "story-sandbox-diag-card warn"
										: "story-sandbox-diag-card"
								}
							>
								<div className="story-sandbox-diag-body">
									<strong>{item.title}</strong>
									<p>{item.detail}</p>
								</div>
								<div className="story-sandbox-diag-actions">
									{item.kind === "csp-eval" ? (
										confirmDynamicEval ? (
											<span className="story-sandbox-confirm">
												<button
													type="button"
													className="btn sm danger"
													disabled={actionBusyId !== null}
													onClick={() =>
														void runDiagnosticAction(
															item.id,
															async () => {
																await api.updateSandboxDynamicEval(
																	storyId,
																	true,
																);
															},
															"已对当前故事允许动态脚本，正在重新加载",
														)
													}
												>
													确认开启（仅本故事）
												</button>
												<button
													type="button"
													className="btn ghost sm"
													onClick={() => setConfirmDynamicEval(false)}
												>
													取消
												</button>
											</span>
										) : (
											<button
												type="button"
												className="btn sm gold"
												disabled={actionBusyId !== null}
												onClick={() => setConfirmDynamicEval(true)}
											>
												允许动态脚本（高风险）
											</button>
										)
									) : null}
									{item.kind === "blocked-domain" &&
									item.suggestedGroup !== "api" ? (
										<button
											type="button"
											className="btn sm gold"
											disabled={actionBusyId !== null}
											onClick={() =>
												void runDiagnosticAction(
													item.id,
													async () => {
														await api.trustSandboxPublicAssets(storyId, {
															enableSandbox: true,
															domains: [item.domain],
														});
													},
													`已允许外部资源 ${item.domain}`,
												)
											}
										>
											允许外部资源
										</button>
									) : null}
									{item.kind === "missing-capability" ? (
										<button
											type="button"
											className="btn sm gold"
											disabled={actionBusyId !== null}
											onClick={() =>
												void runDiagnosticAction(
													item.id,
													async () => {
														await api.updateSandboxCapability(
															storyId,
															item.capability,
															true,
														);
													},
													`已授予权限：${item.title.replace(/^缺少权限：/, "")}`,
												)
											}
										>
											授予此项权限
										</button>
									) : null}
									{item.kind === "runtime-error" ||
									item.kind === "security-parent" ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={reloadHost}
										>
											重新加载
										</button>
									) : null}
									<SandboxSettingsLink
										storyId={storyId}
										onNavigate={closeHost}
									/>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => dismissDiagnostic(item.id)}
									>
										忽略
									</button>
								</div>
							</div>
						))}
					</div>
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
									className="btn sm gold"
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
								className="btn ghost sm"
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
