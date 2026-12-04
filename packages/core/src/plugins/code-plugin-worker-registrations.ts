import type { ContextSlotRequest } from "../context/assembler.js";
import type { ContextSlotContent } from "../domain/context-trace.js";
import type { JsonObject } from "../json.js";
import {
	parseBlockTypeDefinition,
	parseSlotContent,
	parseToolDefinition,
} from "./code-plugin-worker-broker.js";
import {
	type CodePluginTraceKind,
	type CodePluginTraceOutcome,
	type Registration,
	errorText,
	readText,
} from "./code-plugin-worker-types.js";
import type { ExtensionRegistry } from "./registry.js";

export interface RegistrationHost {
	readonly pluginName: string;
	readonly registry: ExtensionRegistry | undefined;
	readonly registrations: Registration[];
	readonly isActive: () => boolean;
	readonly invokeWorker: (
		call: "slot" | "tool",
		name: string,
		payload: unknown,
	) => Promise<unknown>;
	readonly record: (input: {
		readonly kind: CodePluginTraceKind;
		readonly action: string;
		readonly target?: string | null;
		readonly outcome: CodePluginTraceOutcome;
		readonly reason: string | null;
	}) => void;
	readonly fail: (
		reason: string,
		kind: CodePluginTraceKind,
		action: string,
	) => void;
}

export function dispatchRegistrationMessage(
	host: RegistrationHost,
	message: Record<string, unknown>,
): void {
	const kind = message.kind;
	try {
		if (kind === "slot") {
			registerSlot(host, readText(message.name, "slot.name"));
			return;
		}
		if (kind === "tool") {
			registerTool(host, message.definition, message.phases);
			return;
		}
		if (kind === "block-type") {
			registerBlockType(host, message.definition);
			return;
		}
	} catch (error) {
		host.record({
			kind: "registration",
			action: typeof kind === "string" ? kind : "unknown",
			outcome: "rejected",
			target: null,
			reason: errorText(error),
		});
		return;
	}
	if (kind === "mechanism") {
		host.record({
			kind: "registration",
			action: "mechanism",
			outcome: "rejected",
			target: typeof message.name === "string" ? message.name : null,
			reason: "Director 机制已经删除；请改用后台任务或上下文槽位",
		});
		return;
	}
	host.fail(
		`插件 worker 注册了未知扩展点：${String(kind)}`,
		"protocol",
		"message",
	);
}

function registerSlot(host: RegistrationHost, name: string): void {
	const registry = host.registry;
	if (registry === undefined) {
		host.record({
			kind: "registration",
			action: "slot",
			outcome: "rejected",
			target: name,
			reason: "宿主没有提供扩展点注册表",
		});
		return;
	}
	try {
		const remove = registry.addSlot(name, host.pluginName, {
			plugin: host.pluginName,
			provide: async (request) => provideSlot(host, name, request),
		});
		host.registrations.push({ action: "slot", target: name, remove });
		host.record({
			kind: "registration",
			action: "slot",
			outcome: "registered",
			target: name,
			reason: null,
		});
	} catch (error) {
		host.record({
			kind: "registration",
			action: "slot",
			outcome: "rejected",
			target: name,
			reason: errorText(error),
		});
	}
}

async function provideSlot(
	host: RegistrationHost,
	name: string,
	request: ContextSlotRequest,
): Promise<ContextSlotContent | null> {
	if (!host.isActive()) return null;
	try {
		const value = await host.invokeWorker("slot", name, request);
		return parseSlotContent(value, host.pluginName);
	} catch (error) {
		if (host.isActive()) {
			host.record({
				kind: "lifecycle",
				action: "slot",
				outcome: "failed",
				target: name,
				reason: errorText(error),
			});
		}
		return null;
	}
}

function registerTool(
	host: RegistrationHost,
	definition: unknown,
	phases: unknown,
): void {
	const registry = host.registry;
	const parsed = parseToolDefinition(definition, phases);
	if (registry === undefined) {
		host.record({
			kind: "registration",
			action: "tool",
			outcome: "rejected",
			target: parsed.name,
			reason: "宿主没有提供扩展点注册表",
		});
		return;
	}
	try {
		const name = parsed.name;
		const remove = registry.addTool(
			name,
			{
				...parsed,
				execute: (args: JsonObject) => host.invokeWorker("tool", name, args),
			},
			parsed.phases,
		);
		host.registrations.push({ action: "tool", target: name, remove });
		host.record({
			kind: "registration",
			action: "tool",
			outcome: "registered",
			target: name,
			reason: null,
		});
	} catch (error) {
		host.record({
			kind: "registration",
			action: "tool",
			outcome: "rejected",
			target: parsed.name,
			reason: errorText(error),
		});
	}
}

function registerBlockType(host: RegistrationHost, definition: unknown): void {
	const registry = host.registry;
	const parsed = parseBlockTypeDefinition(definition);
	if (registry === undefined) {
		host.record({
			kind: "registration",
			action: "block-type",
			outcome: "rejected",
			target: parsed.name,
			reason: "宿主没有提供扩展点注册表",
		});
		return;
	}
	try {
		const remove = registry.addBlockType(host.pluginName, parsed);
		host.registrations.push({
			action: "block-type",
			target: parsed.name,
			remove,
		});
		host.record({
			kind: "registration",
			action: "block-type",
			outcome: "registered",
			target: parsed.name,
			reason: null,
		});
	} catch (error) {
		host.record({
			kind: "registration",
			action: "block-type",
			outcome: "rejected",
			target: parsed.name,
			reason: errorText(error),
		});
	}
}
