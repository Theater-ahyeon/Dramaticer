import {
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBridgeCapability,
	type SandboxDomainGroups,
	assertSandboxBridgeCapabilityAllowed,
	isHighPrivilegeSandboxCapability,
} from "@dramaticer/core/sandbox";
import type {
	FloorRenderView,
	SandboxBackgroundGenerateRequest,
	SandboxPromptInjectRequest,
	SandboxPromptUninjectRequest,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { onThemeChange } from "../../lib/stage";
import { useToast } from "../../lib/toast";
import {
	FLOOR_SANDBOX_ATTRIBUTES,
	MAX_FLOOR_BRIDGE_TEXT,
	buildFloorSandboxDocument,
	normalizeOverlayDescriptors,
	parseFloorSandboxMessage,
	readFloorSandboxTheme,
} from "../../sandbox/floor-sandbox";
import { MIN_SANDBOX_HEIGHT, clampSandboxHeight } from "../../sandbox/sandbox";
import { dispatchSandboxCryptoRequest } from "../../sandbox/sandbox-crypto-bridge";
import {
	MAX_EVENT_LOOP_DEPTH,
	createFrameTokenBucket,
	sanitizeSandboxEventDepth,
} from "../../sandbox/story-event-bus";
import { useStorySandboxHost } from "../../sandbox/story-sandbox-context";
import { createSandboxToastForwarder } from "../../sandbox/story-sandbox-sync";
import { ImageZoom } from "./ImageZoom";
import { useNearViewport } from "./useNearViewport";

export interface FloorFrameRejection {
	readonly renderer: string;
	readonly nodeId: string | null;
	readonly kind: "bridge" | "network";
	readonly target: string;
	readonly reason: string;
}

export interface FloorFrameProps {
	readonly storyId: string;
	readonly render: FloorRenderView;
	readonly allowedDomainGroups?: SandboxDomainGroups;
	readonly allowedDomains?: readonly string[];
	readonly allowDynamicEval?: boolean;
	readonly grantedCapabilities?: readonly SandboxBridgeCapability[];
	readonly headNodeId?: string | null;
	readonly headRevision?: number;
	readonly onSendMessage: (text: string) => void;
	readonly onFillInput: (text: string) => void;
	readonly onRejected: (rejection: FloorFrameRejection) => void;
	readonly onFloorsMutated?: () => void;
}

/**
 * 轻量化楼层渲染 iframe：
 * - 严格 `sandbox="allow-scripts"`（零 `allow-same-origin`）；
 * - 遵循 L0 13 能力模型（高权限默认关闭 I18）与令牌桶限流；
 * - 接入故事级事件总线同步楼层/状态/存储变更。
 */
export function buildFloorFrameKey(
	nodeId: string,
	groups: SandboxDomainGroups,
	allowDynamicEval = false,
): string {
	const base = `${nodeId}:${groups.media.join(",")}|${groups.cdn.join(",")}|${groups.api.join(",")}`;
	return allowDynamicEval ? `${base}|eval` : base;
}

export function FloorFrame({
	storyId,
	render,
	allowedDomainGroups,
	allowedDomains,
	allowDynamicEval,
	grantedCapabilities = [],
	headNodeId = null,
	headRevision = 0,
	onSendMessage,
	onFillInput,
	onRejected,
	onFloorsMutated,
}: FloorFrameProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const nearViewport = useNearViewport(containerRef);
	const frameRef = useRef<HTMLIFrameElement | null>(null);
	const headRef = useRef({ headNodeId, headRevision });
	headRef.current = { headNodeId, headRevision };
	const [height, setHeight] = useState(MIN_SANDBOX_HEIGHT);
	const initialThemeRef = useRef(readFloorSandboxTheme());
	const [zoomed, setZoomed] = useState<string | null>(null);
	const host = useStorySandboxHost();
	const toast = useToast();
	const callbacks = useRef({
		onSendMessage,
		onFillInput,
		onRejected,
		onFloorsMutated,
		setOverlays: host.setOverlays,
		setScriptButtons: host.setScriptButtons,
		toast,
	});
	callbacks.current = {
		onSendMessage,
		onFillInput,
		onRejected,
		onFloorsMutated,
		setOverlays: host.setOverlays,
		setScriptButtons: host.setScriptButtons,
		toast,
	};

	useEffect(() => {
		const update = () => {
			const next = readFloorSandboxTheme();
			initialThemeRef.current = next;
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

	const renderer = render.renderer ?? "未命名渲染器";
	const permissions = render.permissions;
	const nodeId = render.nodeId;
	const groups: SandboxDomainGroups = useMemo(
		() =>
			allowedDomainGroups ?? {
				media: allowedDomains ?? [],
				cdn: [],
				api: [],
			},
		[allowedDomainGroups, allowedDomains],
	);
	const effectiveAllowDynamicEval =
		allowDynamicEval ?? render.allowDynamicEval === true;
	const frameKey = buildFloorFrameKey(
		render.nodeId,
		groups,
		effectiveAllowDynamicEval,
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: frameKey/nearViewport 变化会挂载或重建 iframe，必须重新绑定新 contentWindow 并复位高度
	useEffect(() => {
		setHeight(MIN_SANDBOX_HEIGHT);
		if (!nearViewport) return;
		const frame = frameRef.current;
		if (frame === null) return;
		const frameId = `floor:${nodeId}`;
		const unregister = host.eventBus.registerFrame(
			frameId,
			() => frame.contentWindow,
		);
		const bucket = createFrameTokenBucket();
		const allowed = new Set<SandboxBridgeCapability>(permissions);
		const known = new Set<string>(SANDBOX_BRIDGE_CAPABILITIES);
		const grantedSet = new Set<SandboxBridgeCapability>(grantedCapabilities);
		const record = (
			kind: "bridge" | "network",
			target: string,
			reason: string,
		) => {
			callbacks.current.onRejected({
				renderer,
				nodeId,
				kind,
				target,
				reason,
			});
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
		const forwardToast = createSandboxToastForwarder((text) =>
			callbacks.current.toast(text),
		);
		const onMessage = (event: MessageEvent): void => {
			if (event.source !== frame.contentWindow) return;
			// 没有 allow-same-origin 的 srcdoc iframe 来源是 "null"。
			if (event.origin !== "null") return;
			const message = parseFloorSandboxMessage(event.data);
			if (message === null) return;
			if (message.kind === "ready" || message.kind === "storage-flush") return;
			if (message.kind === "crypto") {
				dispatchSandboxCryptoRequest(
					message.id,
					message.payload,
					() => bucket.consume(1),
					reply,
				);
				return;
			}
			if (message.kind === "height") {
				setHeight(clampSandboxHeight(message.height));
				return;
			}
			if (message.kind === "toast") {
				forwardToast(message);
				return;
			}
			if (message.kind === "script-buttons") {
				callbacks.current.setScriptButtons(message.buttons);
				return;
			}
			if (message.kind === "violation") {
				record(message.rejection, message.target, message.reason);
				return;
			}
			if (message.kind === "storage") {
				const op = {
					scope: message.scope,
					op: message.op,
					...(message.key !== undefined ? { key: message.key } : {}),
					...(message.value !== undefined ? { value: message.value } : {}),
				};
				host.eventBus.emit("storage:updated", op, { sourceFrameId: frameId });
				void api.mutateSandboxStorage(storyId, op).catch(() => {});
				return;
			}
			if (message.kind === "prompts") {
				if (!bucket.consume(1)) {
					const reason = "沙箱提示词注入调用过于频繁，已限流";
					reply(message.id, false, undefined, reason);
					record("bridge", "prompts", reason);
					return;
				}
				void (async (): Promise<unknown> => {
					if (message.op === "list") {
						return await api.getSandboxPrompts(storyId);
					}
					const body =
						typeof message.payload === "object" && message.payload !== null
							? (message.payload as Record<string, unknown>)
							: {};
					if (message.op === "inject") {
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
					(value) => reply(message.id, true, value),
					(error: unknown) => {
						const reason =
							error instanceof Error ? error.message : String(error);
						reply(message.id, false, undefined, reason);
						record("bridge", "prompts", reason);
					},
				);
				return;
			}
			if (message.kind !== "bridge") return;
			if (!bucket.consume(1)) {
				const reason = "沙箱桥调用过于频繁，已限流";
				reply(message.id, false, undefined, reason);
				record("bridge", message.method, reason);
				return;
			}
			const { id, method, args } = message;
			if (!known.has(method)) {
				const reason = `未知的交互桥方法：${method}`;
				reply(id, false, undefined, reason);
				record("bridge", method, reason);
				return;
			}
			const cap = method as SandboxBridgeCapability;
			const hasCap =
				allowed.has(cap) &&
				(!isHighPrivilegeSandboxCapability(cap) || grantedSet.has(cap));
			if (!hasCap) {
				const check = assertSandboxBridgeCapabilityAllowed(
					cap,
					permissions,
					grantedCapabilities,
				);
				const reason = !check.allowed
					? check.reason
					: isHighPrivilegeSandboxCapability(cap)
						? `高权限沙箱能力 ${cap} 默认关闭，尚未获得玩家显式授权`
						: `渲染器没有声明 ${cap} 权限`;
				reply(id, false, undefined, reason);
				record("bridge", method, reason);
				return;
			}
			void runBridge(cap, args, {
				storyId,
				nodeId,
				renderer,
				getHead: () => headRef.current,
				setHead: (next) => {
					headRef.current = next;
				},
				frameId,
				eventBus: host.eventBus,
				setOverlays: callbacks.current.setOverlays,
				onSendMessage: callbacks.current.onSendMessage,
				onFillInput: callbacks.current.onFillInput,
				openImage: setZoomed,
				onFloorsMutated: callbacks.current.onFloorsMutated,
			}).then(
				(value) => reply(id, true, value),
				(error: unknown) => {
					const reason = error instanceof Error ? error.message : String(error);
					reply(id, false, undefined, reason);
					record("bridge", method, reason);
				},
			);
		};
		const syncViewportHeight = () => {
			frame.contentWindow?.postMessage(
				{ type: "floor:viewport", height: window.innerHeight },
				"*",
			);
		};
		window.addEventListener("message", onMessage);
		window.addEventListener("resize", syncViewportHeight);
		// 首屏 srcdoc 若在监听挂上前已就绪，主动请求一次高度测量，消除初始空白直到滚动才重排。
		syncViewportHeight();
		frame.contentWindow?.postMessage({ type: "floor:measure" }, "*");
		const settleTimer = window.setTimeout(() => {
			frame.contentWindow?.postMessage({ type: "floor:measure" }, "*");
		}, 180);
		return () => {
			window.clearTimeout(settleTimer);
			unregister();
			window.removeEventListener("message", onMessage);
			window.removeEventListener("resize", syncViewportHeight);
		};
	}, [
		storyId,
		nodeId,
		frameKey,
		nearViewport,
		renderer,
		permissions,
		grantedCapabilities,
		host.eventBus,
	]);

	const srcDoc = useMemo(
		() =>
			buildFloorSandboxDocument({
				html: render.html ?? "",
				script: render.script,
				style: render.style,
				allowedDomainGroups: groups,
				allowDynamicEval: effectiveAllowDynamicEval,
				theme: initialThemeRef.current,
				permissions,
				bootNonce: render.bootNonce ?? null,
				vendorAssets: render.vendorAssets ?? null,
				externalAssets: render.externalAssets ?? [],
				...(host.storageSnapshot === null
					? {}
					: { storageSnapshot: host.storageSnapshot }),
			}),
		[
			render,
			groups,
			effectiveAllowDynamicEval,
			permissions,
			host.storageSnapshot,
		],
	);

	return (
		<div ref={containerRef} className="floor-sandbox">
			{nearViewport ? (
				<iframe
					key={frameKey}
					ref={frameRef}
					title={`楼层渲染：${render.name ?? renderer}`}
					sandbox={FLOOR_SANDBOX_ATTRIBUTES}
					srcDoc={srcDoc}
					onLoad={() => {
						frameRef.current?.contentWindow?.postMessage(
							{ type: "floor:measure" },
							"*",
						);
					}}
					style={{ height: `${height}px` }}
				/>
			) : (
				<div
					className="floor-sandbox-placeholder"
					style={{ height: `${height}px` }}
					aria-hidden="true"
				/>
			)}
			{zoomed === null ? null : (
				<ImageZoom src={zoomed} onClose={() => setZoomed(null)} />
			)}
		</div>
	);
}

async function runBridge(
	method: SandboxBridgeCapability,
	args: readonly unknown[],
	context: {
		readonly storyId: string;
		readonly nodeId: string;
		readonly renderer: string;
		readonly getHead: () => {
			readonly headNodeId: string | null;
			readonly headRevision: number;
		};
		readonly setHead: (next: {
			readonly headNodeId: string | null;
			readonly headRevision: number;
		}) => void;
		readonly frameId: string;
		readonly eventBus: ReturnType<typeof useStorySandboxHost>["eventBus"];
		readonly setOverlays: (
			items: ReturnType<typeof normalizeOverlayDescriptors>,
		) => void;
		readonly onSendMessage: (text: string) => void;
		readonly onFillInput: (text: string) => void;
		readonly openImage: (src: string) => void;
		readonly onFloorsMutated?: () => void;
	},
): Promise<unknown> {
	switch (method) {
		case "sendMessage": {
			const text = readBridgeText(args[0]);
			context.onSendMessage(text);
			return null;
		}
		case "fillInput": {
			const text = readBridgeText(args[0]);
			context.onFillInput(text);
			return null;
		}
		case "readState": {
			const path = readStatePath(args[0]);
			const view = await api.readSandboxState(
				context.storyId,
				context.nodeId,
				path,
			);
			return view.value;
		}
		case "writeState": {
			const write = readStateWrite(args[0]);
			const result = await api.writeSandboxState(context.storyId, {
				renderer: context.renderer,
				nodeId: context.nodeId,
				write,
			});
			context.eventBus.emit(
				"state:changed",
				{ nodeId: context.nodeId },
				{ sourceFrameId: context.frameId },
			);
			return result;
		}
		case "openImage": {
			context.openImage(readImageSource(args[0]));
			return null;
		}
		case "storage": {
			return await api.getSandboxStorage(context.storyId);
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
			return context.eventBus.emit(payload.event, payload.payload, {
				sourceFrameId: context.frameId,
				depth,
			});
		}
		case "overlay": {
			const next = normalizeOverlayDescriptors(args[0]);
			if (next.length === 0) throw new Error("overlay 描述不能为空");
			context.setOverlays(next);
			return next;
		}
		case "readFloors": {
			const q =
				typeof args[0] === "object" && args[0] !== null
					? (args[0] as Record<string, unknown>)
					: {};
			return await api.getSandboxFloors(context.storyId, {
				...(typeof q.start === "number" ? { start: q.start } : {}),
				...(typeof q.end === "number" ? { end: q.end } : {}),
				...(typeof q.limit === "number" ? { limit: q.limit } : {}),
				...(q.includeSwipes === true ? { includeSwipes: true } : {}),
			});
		}
		case "mutateFloors": {
			const body = args[0] as { readonly operations?: unknown };
			if (!body || !Array.isArray(body.operations)) {
				throw new Error("mutateFloors 需要 operations 数组");
			}
			const head = context.getHead();
			const result = await api.mutateSandboxFloors(context.storyId, {
				renderer: context.renderer,
				expectedHeadId: head.headNodeId,
				expectedRevision: head.headRevision,
				operations: body.operations as never,
			});
			context.setHead({
				headNodeId: result.headNodeId,
				headRevision: result.headRevision,
			});
			context.onFloorsMutated?.();
			context.eventBus.emit(
				"floor:updated",
				{ floorsWindow: result.messages },
				{ sourceFrameId: context.frameId },
			);
			return result;
		}
		case "readLore": {
			return await api.getSandboxLore(context.storyId);
		}
		case "writeLore": {
			const body = args[0] as { readonly entries?: unknown };
			if (!body || !Array.isArray(body.entries)) {
				throw new Error("writeLore 需要 entries 数组");
			}
			return await api.mutateSandboxLore(context.storyId, {
				renderer: context.renderer,
				entries: body.entries as never,
			});
		}
		case "backgroundGenerate": {
			const reqArg =
				typeof args[0] === "object" && args[0] !== null
					? (args[0] as Record<string, unknown>)
					: typeof args[0] === "string"
						? { prompt: args[0] }
						: {};
			const reqBody: SandboxBackgroundGenerateRequest = {
				renderer: context.renderer,
				...(reqArg.mode === "raw" ||
				reqArg.mode === "quiet" ||
				reqArg.mode === "generate"
					? { mode: reqArg.mode }
					: {}),
				...(typeof reqArg.prompt === "string" ? { prompt: reqArg.prompt } : {}),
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
			return await api.generateSandboxBackground(context.storyId, reqBody);
		}
	}
}

function readBridgeText(value: unknown): string {
	if (typeof value !== "string") {
		throw new Error("参数必须是字符串");
	}
	const text = value.trim();
	if (text.length === 0) throw new Error("参数不能为空");
	if (text.length > MAX_FLOOR_BRIDGE_TEXT) {
		throw new Error(`参数不能超过 ${MAX_FLOOR_BRIDGE_TEXT} 个字符`);
	}
	return text;
}

function readStatePath(value: unknown): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > 20) {
		throw new Error("状态路径必须是最多 20 段的数组");
	}
	return value.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`状态路径第 ${index + 1} 段必须是非空字符串`);
		}
		return segment;
	});
}

function readStateWrite(value: unknown): {
	readonly path: readonly string[];
	readonly op: "set" | "delete";
	readonly value?: unknown;
} {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("写入必须是一个对象");
	}
	const write = value as {
		readonly path?: unknown;
		readonly op?: unknown;
		readonly value?: unknown;
	};
	const path = readStatePath(write.path);
	if (write.op !== "set" && write.op !== "delete") {
		throw new Error("写入的 op 只能是 set 或 delete");
	}
	if (write.op === "set") {
		return { path, op: "set", value: write.value ?? null };
	}
	return { path, op: "delete" };
}

function readImageSource(value: unknown): string {
	if (typeof value !== "string" || value.length === 0 || value.length > 2_000) {
		throw new Error("图片地址必须是长度不超过 2000 的字符串");
	}
	if (!/^(https?:\/\/|data:image\/|blob:|\/)/.test(value)) {
		throw new Error("图片地址只接受 http、data、blob 或站内路径");
	}
	return value;
}
