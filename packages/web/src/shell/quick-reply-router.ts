import type { SandboxSlashExecutionResult } from "../sandbox/sandbox-slash-bridge";

/**
 * STScript 快捷指令路由与安全拦截器：
 * 严禁将 `/setvar` `/getvar` `/echo` `/popup` `/input` `/let` `/var` `/if` `/while`
 * `/getwi` `/setwi` `/genraw` `/run` 或任何含 `|` 管道的 STScript 指令当成普通用户消息发给 LLM。
 */
export interface QuickReplyRouteDeps {
	readonly sendOrQueueText: (text: string) => void;
	readonly insertDraft: (text: string) => void;
	readonly setDraftText: (text: string) => void;
	readonly onPush?: (push: "advance" | "quick" | "jump") => void;
	readonly onOpenAssistant?: (prompt?: string) => void;
	readonly onToast: (message: string) => void;
	readonly onPopup: (message: string) => void;
	readonly triggerSandboxSlash?:
		| ((command: string) => Promise<SandboxSlashExecutionResult>)
		| null;
}

export type QuickReplyRouteOutcome =
	| { readonly kind: "empty" }
	| { readonly kind: "sent" }
	| { readonly kind: "native"; readonly command: string }
	| {
			readonly kind: "sandbox";
			readonly ok: boolean;
			readonly value?: string;
			readonly error?: string;
	  }
	| { readonly kind: "local"; readonly command: string }
	| { readonly kind: "blocked"; readonly reason: string };

/** 检测是否包含未转义、未加引号的 STScript 管道符 `|`。 */
export function hasUnquotedStScriptPipe(text: string): boolean {
	let quote: "'" | '"' | null = null;
	let escaped = false;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (quote !== null) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "|") {
			return true;
		}
	}
	return false;
}

const STSCRIPT_COMMANDS: Readonly<Record<string, true>> = {
	"/setvar": true,
	"/getvar": true,
	"/echo": true,
	"/popup": true,
	"/input": true,
	"/let": true,
	"/var": true,
	"/if": true,
	"/while": true,
	"/getwi": true,
	"/setwi": true,
	"/genraw": true,
	"/run": true,
};

const NATIVE_COMMANDS: Readonly<Record<string, true>> = {
	"/continue": true,
	"/push": true,
	"/scene": true,
	"/jump": true,
	"/assistant": true,
	"/insert": true,
	"/send": true,
	"/setinput": true,
};

/** 仅拦截已知 STScript、原生命令与含未加引号管道的命令；RP 的 `/me`、`/say` 保持正文。 */
export function isStScriptOrSlashCommand(raw: string): boolean {
	const text = raw.trim();
	if (!text) return false;
	if (hasUnquotedStScriptPipe(text)) return true;
	const command = text.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	return (
		STSCRIPT_COMMANDS[command] === true || NATIVE_COMMANDS[command] === true
	);
}

/** 剥离 `/echo severity=info title="提示" 正文` 前置命名参数，提取可读正文。 */
function stripLeadingNamedArgs(arg: string): string {
	let rest = arg.trim();
	while (rest.length > 0) {
		const match =
			/^[A-Za-z_][\w-]*(?:=(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\S+))\s*/.exec(
				rest,
			);
		if (!match) break;
		rest = rest.slice(match[0].length);
	}
	return rest.trim();
}

function summarizeCommand(msg: string): string {
	const firstToken = msg.trim().split(/\s+/)[0] ?? msg.trim();
	return firstToken.length > 32 ? `${firstToken.slice(0, 32)}…` : firstToken;
}

function runLocalSafeCommand(
	cmd: string,
	arg: string,
	deps: QuickReplyRouteDeps,
): QuickReplyRouteOutcome | null {
	if (cmd === "/echo") {
		const body = stripLeadingNamedArgs(arg);
		deps.onToast(body || "（空回显）");
		return { kind: "local", command: "/echo" };
	}
	if (cmd === "/popup") {
		const body = stripLeadingNamedArgs(arg);
		deps.onPopup(body || "（空弹窗提示）");
		return { kind: "local", command: "/popup" };
	}
	if (cmd === "/input" || cmd === "/setinput") {
		const body = stripLeadingNamedArgs(arg);
		if (body) {
			deps.setDraftText(body);
			deps.onToast("已通过本地指令填入写作台，确认后可发送");
		} else {
			deps.onToast("请在写作台输入内容后发送");
		}
		return { kind: "local", command: cmd };
	}
	return null;
}

/**
 * 执行单条快捷指令：
 * 1. 普通非指令文本走 `sendOrQueueText`；
 * 2. 单段 Dramaticer 原生快捷命令直接触发对应宿主回调；
 * 3. 其余 STScript 指令及任何含 `|` 管道指令优先转发活跃故事沙箱 `triggerSlash`，
 *    对 `/echo` `/popup` `/input` `/send` 提供本地安全执行或提示，无活跃沙箱时显式拦截提示，绝不误发原文给 LLM。
 */
export async function routeQuickReplyMessage(
	rawMessage: string,
	deps: QuickReplyRouteDeps,
): Promise<QuickReplyRouteOutcome> {
	const msg = rawMessage.trim();
	if (!msg) return { kind: "empty" };

	if (!isStScriptOrSlashCommand(msg)) {
		deps.sendOrQueueText(msg);
		return { kind: "sent" };
	}

	const isPipeline = hasUnquotedStScriptPipe(msg);
	const spaceIdx = msg.indexOf(" ");
	const cmd = (spaceIdx < 0 ? msg : msg.slice(0, spaceIdx)).toLowerCase();
	const arg = spaceIdx < 0 ? "" : msg.slice(spaceIdx + 1).trim();

	if (!isPipeline) {
		if (cmd === "/continue" || cmd === "/push") {
			deps.onPush?.("advance");
			return { kind: "native", command: cmd };
		}
		if (cmd === "/scene") {
			deps.onPush?.("quick");
			return { kind: "native", command: cmd };
		}
		if (cmd === "/jump") {
			deps.onPush?.("jump");
			return { kind: "native", command: cmd };
		}
		if (cmd === "/assistant") {
			deps.onOpenAssistant?.(arg || undefined);
			return { kind: "native", command: cmd };
		}
		if (cmd === "/insert") {
			if (arg) {
				deps.insertDraft(arg);
			} else {
				deps.onToast("/insert 缺少要填入写作台的内容");
			}
			return { kind: "native", command: cmd };
		}
		if (cmd === "/send") {
			if (arg && !isStScriptOrSlashCommand(arg)) {
				deps.sendOrQueueText(arg);
				return { kind: "local", command: "/send" };
			}
			deps.onToast(
				arg
					? "/send 参数包含未展开的 STScript 指令，已拦截（未发送给模型）"
					: "/send 缺少要发送的正文内容",
			);
			return { kind: "blocked", reason: "invalid-send-arg" };
		}
	}

	// 优先通过当前活跃故事沙箱宿主转发 triggerSlash
	if (deps.triggerSandboxSlash) {
		const result = await deps.triggerSandboxSlash(msg);
		if (result.handledBySandbox) {
			if (result.ok) {
				if (!isPipeline && cmd === "/popup") {
					deps.onPopup(
						result.value || stripLeadingNamedArgs(arg) || "（空提示）",
					);
				} else if (result.value && cmd !== "/echo") {
					deps.onToast(result.value);
				} else if (cmd !== "/echo") {
					deps.onToast(`已在沙箱中执行 ${summarizeCommand(msg)}`);
				}
				return {
					kind: "sandbox",
					ok: true,
					...(result.value !== undefined ? { value: result.value } : {}),
				};
			}
			// 沙箱不支持单段 /popup 等指令时降级到本地安全执行
			if (!isPipeline) {
				const localFallback = runLocalSafeCommand(cmd, arg, deps);
				if (localFallback !== null) return localFallback;
			}
			deps.onToast(
				result.error ||
					`沙箱执行 ${summarizeCommand(msg)} 失败，已拦截（未发送给模型）`,
			);
			return {
				kind: "sandbox",
				ok: false,
				...(result.error !== undefined ? { error: result.error } : {}),
			};
		}
	}

	// 无活跃沙箱：对单段 /echo /popup /input 提供本地安全执行或提示
	if (!isPipeline) {
		const local = runLocalSafeCommand(cmd, arg, deps);
		if (local !== null) return local;
	}

	deps.onToast(
		`STScript 指令「${summarizeCommand(msg)}」需要已启用的原卡沙箱环境，已拦截（未发送给模型）`,
	);
	return { kind: "blocked", reason: "no-active-sandbox" };
}
