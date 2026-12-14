import type { StEjsRuntime } from "./runtime.js";
import { encodeSandboxValue } from "./sandbox-values.js";

function stringifySimple(value: unknown): string {
	if (value === undefined || value === null) return "";
	return String(value);
}

export function invokeHostFunction(
	runtime: StEjsRuntime,
	name: string,
	args: readonly unknown[],
): unknown {
	if (name === "get_message_variable") {
		const rawKey = typeof args[0] === "string" ? args[0] : "";
		const stripped = rawKey.startsWith("stat_data.")
			? rawKey.slice(10)
			: rawKey;
		return runtime.variables.read(stripped.length > 0 ? stripped : null);
	}
	if (name === "addvar") {
		const key = typeof args[0] === "string" ? args[0] : "";
		const delta = args[1];
		if (typeof delta === "number" && Number.isFinite(delta)) {
			return runtime.invokeSandboxFunction("incvar", [key, delta, args[2]]);
		}
		const prev = runtime.variables.read(key);
		const next = Array.isArray(prev)
			? [...prev, delta]
			: `${stringifySimple(prev)}${stringifySimple(delta)}`;
		return runtime.invokeSandboxFunction("setvar", [key, next, args[2]]);
	}
	return runtime.invokeSandboxFunction(name, args);
}

export function formatErrorPayload(name: string, message: string): string {
	return JSON.stringify({ ok: false, error: { name, message } });
}

export function formatSuccessPayload(
	runtime: StEjsRuntime,
	responseBytes: number,
	value: unknown,
): string {
	const json = JSON.stringify({
		ok: true,
		value: encodeSandboxValue(value),
		variables: encodeSandboxValue(runtime.variables.variables),
	});
	if (Buffer.byteLength(json, "utf8") > responseBytes) {
		return formatErrorPayload(
			"StEjsSandboxError",
			`返回值 ${Buffer.byteLength(json, "utf8")} 字节，超过沙箱缓冲区 ${responseBytes} 字节`,
		);
	}
	return json;
}
