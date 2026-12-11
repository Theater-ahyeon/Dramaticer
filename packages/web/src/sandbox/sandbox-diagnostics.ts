import {
	type SandboxBridgeCapability,
	type SandboxDomainGroup,
	classifySandboxDomainHint,
	isForbiddenSsrfHost,
	isHighPrivilegeSandboxCapability,
} from "@dramaticer/core/sandbox";
export {
	type StorySandboxOpenMode,
	type StorySandboxViewMode,
	extractActiveStoryIdFromPathname,
	readStoredSandboxPanelMode,
	writeStoredSandboxPanelMode,
} from "./story-sandbox-context";

export type SandboxDiagnosticItem =
	| {
			readonly id: string;
			readonly kind: "csp-eval";
			readonly title: string;
			readonly detail: string;
	  }
	| {
			readonly id: string;
			readonly kind: "blocked-domain";
			readonly title: string;
			readonly detail: string;
			readonly domain: string;
			readonly suggestedGroup: SandboxDomainGroup;
	  }
	| {
			readonly id: string;
			readonly kind: "missing-capability";
			readonly title: string;
			readonly detail: string;
			readonly capability: SandboxBridgeCapability;
	  }
	| {
			readonly id: string;
			readonly kind: "security-parent";
			readonly title: string;
			readonly detail: string;
	  }
	| {
			readonly id: string;
			readonly kind: "runtime-error";
			readonly title: string;
			readonly detail: string;
	  };

const MAX_DIAGNOSTICS = 8;

const CAPABILITY_LABELS: Readonly<Record<SandboxBridgeCapability, string>> = {
	sendMessage: "代发对话消息",
	fillInput: "填入输入框",
	readState: "读取角色状态",
	writeState: "修改角色状态与变量",
	openImage: "放大查看图片",
	storage: "使用本地存储",
	events: "同步楼层事件",
	overlay: "注册悬浮面板按钮",
	readFloors: "读取对话楼层",
	mutateFloors: "修改或新增对话楼层",
	readLore: "读取世界书设定",
	writeLore: "修改世界书设定",
	backgroundGenerate: "后台静默调用模型",
};

export function describeSandboxCapability(
	capability: SandboxBridgeCapability,
): string {
	return CAPABILITY_LABELS[capability] ?? capability;
}

export function extractBlockedDomainHost(rawTarget: string): string | null {
	const trimmed = rawTarget.trim();
	if (
		trimmed.length === 0 ||
		trimmed === "eval" ||
		trimmed === "inline" ||
		trimmed === "about" ||
		(trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
		trimmed.startsWith("data:") ||
		trimmed.startsWith("blob:")
	) {
		return null;
	}
	try {
		const parsed = new URL(
			trimmed.startsWith("//")
				? `https:${trimmed}`
				: /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
					? trimmed
					: `https://${trimmed}`,
		);
		const host = (parsed.port ? parsed.host : parsed.hostname)
			.toLowerCase()
			.replace(/\.$/, "");
		if (
			host.length === 0 ||
			host === "localhost" ||
			host === "sandbox.local" ||
			host.endsWith(".sandbox.local") ||
			host.startsWith("127.") ||
			host === "[::1]" ||
			isForbiddenSsrfHost(host)
		) {
			return null;
		}
		return host;
	} catch {
		return null;
	}
}

export function diagnoseSandboxViolation(input: {
	readonly rejection: "bridge" | "network";
	readonly target: string;
	readonly reason: string;
}): SandboxDiagnosticItem | null {
	const targetLower = input.target.trim().toLowerCase();
	const reasonLower = input.reason.toLowerCase();
	if (targetLower === "eval" || reasonLower.includes("unsafe-eval")) {
		return {
			id: "csp-eval",
			kind: "csp-eval",
			title: "动态脚本被拦截",
			detail:
				"原卡尝试执行动态脚本（new Function / eval），当前故事默认关闭该高风险权限。",
		};
	}
	if (input.rejection === "bridge" && targetLower.includes("parent.document")) {
		return {
			id: "security-parent",
			kind: "security-parent",
			title: "已隔离跨窗口访问",
			detail:
				"原卡尝试读取外层宿主页面，已由沙箱安全拦截；若界面显示不完整，可重新加载或检查权限。",
		};
	}
	if (input.rejection === "network") {
		const host = extractBlockedDomainHost(input.target);
		if (host !== null) {
			const suggestedGroup: SandboxDomainGroup =
				reasonLower.includes("connect-src") ||
				reasonLower.includes("仅允许自定义 api")
					? "api"
					: classifySandboxDomainHint(host);
			return {
				id: `domain:${host}`,
				kind: "blocked-domain",
				title:
					suggestedGroup === "api"
						? `网络请求被拦截：${host}`
						: `外部资源被拦截：${host}`,
				detail:
					suggestedGroup === "api"
						? "原卡发起的网络请求默认关闭，需在权限设置中手动允许。"
						: "该域名属于图片或前端脚本资源，允许后重新加载即可生效。",
				domain: host,
				suggestedGroup,
			};
		}
	}
	return null;
}

export function diagnoseSandboxCapabilityDenied(
	capability: SandboxBridgeCapability,
): SandboxDiagnosticItem | null {
	if (!isHighPrivilegeSandboxCapability(capability)) return null;
	const label = describeSandboxCapability(capability);
	return {
		id: `cap:${capability}`,
		kind: "missing-capability",
		title: `缺少权限：${label}`,
		detail: `原卡请求「${label}」（${capability}），该高权限默认关闭，授予后将重新加载面板。`,
		capability,
	};
}

export function diagnoseSandboxRuntimeError(input: {
	readonly scriptName: string;
	readonly message: string;
	readonly code: "security" | "eval" | "script";
}): SandboxDiagnosticItem {
	if (input.code === "eval") {
		return {
			id: "csp-eval",
			kind: "csp-eval",
			title: "动态脚本被拦截",
			detail:
				"原卡调用了动态脚本（new Function / eval），当前故事默认关闭该高风险权限。",
		};
	}
	if (input.code === "security") {
		return {
			id: "security-parent",
			kind: "security-parent",
			title: "已隔离跨窗口访问",
			detail:
				"原卡尝试直接读取外层页面窗口，已由沙箱安全拦截，不会影响其它脚本运行。",
		};
	}
	const prefix = input.scriptName ? `${input.scriptName}：` : "";
	const detail = `${prefix}${input.message}`.slice(0, 260);
	return {
		id: `err:${detail.slice(0, 80)}`,
		kind: "runtime-error",
		title: "原卡脚本运行异常",
		detail,
	};
}

export function appendSandboxDiagnostic(
	previous: readonly SandboxDiagnosticItem[],
	next: SandboxDiagnosticItem | null,
): readonly SandboxDiagnosticItem[] {
	if (next === null) return previous;
	const deduped = previous.filter((item) => item.id !== next.id);
	return [next, ...deduped].slice(0, MAX_DIAGNOSTICS);
}
