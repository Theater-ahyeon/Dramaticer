// 沙箱路由共享策略护栏：渲染器声明校验、高权限能力拒绝审计、故事作用域解析与文本长度约束。
import {
	type SandboxBridgeCapability,
	type StoryAssembledScope,
	type StoryStore,
	assertSandboxBridgeCapabilityAllowed,
	readStorySandboxGrantedCapabilities,
	recordSandboxRejection,
} from "@dramaticer/core";
import { HttpError } from "./http.js";
import { storyRendererDeclaredPolicy } from "./renderers.js";
import { fieldError, requireText } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

export function boundedText(value: unknown, path: string, max: number): string {
	const text = requireText(value, path);
	if (text.length > max) {
		throw fieldError(path, `${path} 不能超过 ${max} 个字符`);
	}
	return text;
}

export async function resolveStoryScope(
	options: ApiRouteOptions,
	storyId: string,
): Promise<StoryAssembledScope | undefined> {
	if (options.scopeManager !== undefined && options.scopeManager !== null) {
		return await options.scopeManager.getScope(storyId);
	}
	if (options.runtime !== null) {
		return await options.runtime.getScope(storyId);
	}
	return undefined;
}

export function requireDeclaredRenderer(
	options: ApiRouteOptions,
	storyId: string,
	renderer: string,
) {
	const declaredPolicy = storyRendererDeclaredPolicy(
		options.store,
		storyId,
		renderer,
		options.extensions,
	);
	if (declaredPolicy === null) {
		throw new HttpError(
			403,
			"forbidden",
			`未知或已关闭的楼层渲染器：${renderer}`,
		);
	}
	return declaredPolicy;
}

export function requireSandboxBridgeCapability(params: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly renderer: string;
	readonly capability: SandboxBridgeCapability;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly nodeId: string | null;
}): void {
	const granted = readStorySandboxGrantedCapabilities(
		params.store,
		params.storyId,
	);
	const capCheck = assertSandboxBridgeCapabilityAllowed(
		params.capability,
		params.permissions,
		granted,
	);
	if (!capCheck.allowed) {
		recordSandboxRejection(params.store, {
			storyId: params.storyId,
			nodeId: params.nodeId,
			renderer: params.renderer,
			kind: "bridge",
			target: params.capability,
			reason: capCheck.reason,
		});
		throw new HttpError(403, "forbidden", capCheck.reason);
	}
}
