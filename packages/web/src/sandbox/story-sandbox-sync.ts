import { api } from "../api";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

export type LiveSandboxSyncKind =
	| "turn-completed"
	| "settled"
	| "branch-switched";

export interface LiveSandboxSyncDetail {
	readonly storyId: string;
	readonly kind: LiveSandboxSyncKind;
	readonly nodeId?: string | null;
}

/** 宿主沙箱脚本直接挂载到 `#chat .mes[mesid="N"] .mes_text` 的楼层槽位描述。 */
export interface SandboxChatSlot {
	readonly messageId: number;
	readonly nodeId: string;
	readonly height: number;
}

/** 宿主沙箱脚本挂载在 body / #sheld 上的独立悬浮入口描述（浮球、侧栏手柄、终端面板）。 */
export interface SandboxFloatingWidget {
	readonly id: string;
	readonly label: string;
	readonly badge?: string;
}

export function notifySandboxLiveSync(detail: LiveSandboxSyncDetail): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<LiveSandboxSyncDetail>("dramaticer:sandbox-sync-live", {
			detail,
		}),
	);
}

export function notifySandboxStateMutated(storyId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<{ readonly storyId: string }>(
			"dramaticer:sandbox-state-mutated",
			{ detail: { storyId } },
		),
	);
}

/**
 * 订阅 Dramaticer 回合完成/结算/切分支事件，拉取最新 `floorsWindow` 与 `mvu` 状态，
 * 直接推送给常驻原卡沙箱 iframe，驱动 `MESSAGE_RECEIVED` / `GENERATION_STOPPED` / `mag_variable_update_ended`。
 */
export function subscribeSandboxLiveSync(options: {
	readonly storyId: string;
	readonly getFrameWindow: () => Window | null;
	readonly syncHead: (head: {
		readonly headNodeId: string | null;
		readonly headRevision: number;
	}) => void;
}): () => void {
	let disposed = false;
	let seq = 0;

	const onSync = (event: Event) => {
		const detail = (event as CustomEvent<LiveSandboxSyncDetail>).detail;
		if (!detail || detail.storyId !== options.storyId) return;
		const runSeq = ++seq;
		void (async () => {
			try {
				const floorsView = await api.getSandboxFloors(options.storyId, {
					limit: 100,
				});
				if (disposed || runSeq !== seq) return;
				options.syncHead({
					headNodeId: floorsView.headNodeId,
					headRevision: floorsView.headRevision,
				});
				const targetNodeId = detail.nodeId ?? floorsView.headNodeId;
				let mvuValue: unknown = null;
				if (targetNodeId !== null) {
					try {
						const stateView = await api.readSandboxState(
							options.storyId,
							targetNodeId,
							["mvu"],
						);
						mvuValue = stateView.value;
					} catch (error) {
						reportRuntimeDiagnostic({
							source: "web",
							operation: "sandbox.state-sync",
							fallback: "继续同步楼层，跳过尚未就绪的 mvu 状态",
							error,
						});
					}
				}
				if (disposed || runSeq !== seq) return;
				const win = options.getFrameWindow();
				if (win === null) return;
				if (
					mvuValue !== null &&
					typeof mvuValue === "object" &&
					!Array.isArray(mvuValue)
				) {
					win.postMessage(
						{
							type: "sandbox:event",
							event: "state:changed",
							payload: {
								storyId: options.storyId,
								nodeId: targetNodeId,
								mvu: mvuValue,
							},
							depth: 1,
						},
						"*",
					);
				}
				if (detail.kind === "turn-completed") {
					win.postMessage(
						{
							type: "sandbox:event",
							event: "floor:added",
							payload: {
								storyId: options.storyId,
								nodeId: targetNodeId,
								floorsWindow: floorsView.messages,
							},
							depth: 1,
						},
						"*",
					);
				} else if (detail.kind === "branch-switched") {
					win.postMessage(
						{
							type: "sandbox:event",
							event: "branch:switched",
							payload: {
								storyId: options.storyId,
								nodeId: targetNodeId,
								floorsWindow: floorsView.messages,
							},
							depth: 1,
						},
						"*",
					);
				}
			} catch (error) {
				reportRuntimeDiagnostic({
					source: "web",
					operation: "sandbox.live-sync",
					fallback: "保持正文显示，等待下一次同步事件",
					error,
				});
			}
		})();
	};

	window.addEventListener("dramaticer:sandbox-sync-live", onSync);
	return () => {
		disposed = true;
		window.removeEventListener("dramaticer:sandbox-sync-live", onSync);
	};
}

/** 玩家发起回合时通知原卡事件总线，并将遮挡正文的弹窗/全屏向导自动切为分屏（桌面）或收起（窄屏）。 */
export function transitionSandboxOnTurnStart(
	sandboxHost: {
		readonly openMode: string;
		readonly eventBus: {
			emit: (event: "floor:sent", payload: unknown) => void;
		};
		readonly setViewMode: (mode: "split") => void;
		readonly closeHost: () => void;
	},
	storyId: string,
): void {
	sandboxHost.eventBus.emit("floor:sent", { storyId });
	if (
		sandboxHost.openMode === "modal" ||
		sandboxHost.openMode === "fullscreen"
	) {
		if (typeof window !== "undefined" && window.innerWidth >= 1080) {
			sandboxHost.setViewMode("split");
		} else {
			sandboxHost.closeHost();
		}
	}
}

/**
 * 识别原卡启动引导占位楼层（如 `YINQI_BOOT` / 脚本未启用提示）：
 * - 若第 1 楼已由楼层显示正则或直出 HTML 正常渲染出前端（`hasRenderedFrame === true`），绝不吞噬该楼层（如 `<捏人233>`、`[DM系统：实体降临]`、`【封面】`）；
 * - 仅在仍停留在第 1 楼、原卡宿主已启用、且第 1 楼无独立前端渲染结果并明确命中启动桩标识时生效。
 */
export function isCardBootStubFloor(
	raw: string,
	totalFloors: number,
	sandboxHostEnabled: boolean,
	hasRenderedFrame = false,
): boolean {
	if (!sandboxHostEnabled || totalFloors !== 1 || hasRenderedFrame)
		return false;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return false;
	if (
		trimmed.length <= 520 &&
		/(?:YINQI_BOOT|酒馆助手脚本|嵌入式脚本|正在初始化\.\.\.|向导界面|未启用脚本|开启.*脚本)/i.test(
			trimmed,
		)
	) {
		return true;
	}
	return false;
}

/** 检测未启用原卡沙箱时楼层正文是否包含大段前端 HTML/CSS/JS 源码，避免首屏裸吐数万字代码顶出开启横幅。 */
export function isRawCardFrontendMarkup(raw: string): boolean {
	if (raw.length < 360) return false;
	return /(?:<!doctype\s+html\b|<html\b|<style\b[\s\S]{40,}<\/style>|<script\b[\s\S]{40,}<\/script>|```html\b)/i.test(
		raw,
	);
}

export interface SandboxScriptButton {
	readonly scriptId: string;
	readonly name: string;
}

export interface SandboxStorageSnapshot {
	readonly local: Readonly<Record<string, string>>;
	readonly session: Readonly<Record<string, string>>;
}

export interface SandboxToastPayload {
	readonly level: "success" | "info" | "warning" | "error";
	readonly title: string;
	readonly message: string;
}

const MVU_NOISY_STARTUP_RE =
	/^\[MVU\]\s*(?:Script loaded|Dedicated settings panel|Automatic cleanup|More custom API|Built-in jailbreak|Concurrent variable-update|变量更新脚本已加载)/i;

/**
 * 沙箱内 `toastr` → 宿主轻提示防刷屏桥：
 * - 过滤非错误的 MVU 启动/更新日志刷屏（原本会在卡片内堆满 6+ 张绿色大卡）；
 * - 15 秒内同文案去重，4 秒窗口最多放行 2 条，避免卡片高频提示打断阅读。
 */
export function createSandboxToastForwarder(
	showHostToast: (text: string) => void,
): (payload: SandboxToastPayload) => void {
	const seenAt = new Map<string, number>();
	let windowStart = 0;
	let windowCount = 0;
	return (payload) => {
		const joined = [payload.title, payload.message]
			.map((s) => s.trim())
			.filter((s) => s.length > 0)
			.join(" · ");
		if (joined.length === 0) return;
		if (payload.level !== "error" && MVU_NOISY_STARTUP_RE.test(joined)) {
			return;
		}
		const now = Date.now();
		const prev = seenAt.get(joined);
		if (prev !== undefined && now - prev < 15_000) {
			return;
		}
		if (now - windowStart > 4_000) {
			windowStart = now;
			windowCount = 0;
		}
		if (windowCount >= 2 && payload.level !== "error") {
			return;
		}
		seenAt.set(joined, now);
		if (seenAt.size > 40) {
			const oldestKey = seenAt.keys().next().value;
			if (oldestKey !== undefined) seenAt.delete(oldestKey);
		}
		windowCount += 1;
		showHostToast(joined.slice(0, 160));
	};
}
