import { CODE_PLUGIN_PERMISSION_KINDS } from "./code-plugins.js";

export const DEFAULT_ACTIVATION_TIMEOUT_MS = 10_000;
export const DEFAULT_INVOKE_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_MESSAGE_BYTES = 1_048_576;
export const DEFAULT_MAX_TRACE_ENTRIES = 200;

export const CAPABILITY_KINDS: ReadonlySet<string> = new Set(
	CODE_PLUGIN_PERMISSION_KINDS,
);

/**
 * worker 线程里的插件外壳。入口模块导出 `activate(api, config)` 或默认导出
 * 同名函数；所有能力调用都经消息端口交给主线程判定。
 */
export const WORKER_SOURCE = String.raw`
"use strict";
const { parentPort, workerData } = require("node:worker_threads");

const slots = new Map();
const tools = new Map();
const disposes = [];
const pending = new Map();
let nextId = 1;
let disposed = false;

function errorText(error) {
	return error && typeof error.message === "string"
		? error.message
		: String(error);
}

function post(message) {
	try {
		parentPort.postMessage(message);
	} catch (error) {
		parentPort.postMessage({
			type: "protocol-error",
			reason: "worker 无法发送消息：" + errorText(error),
		});
	}
}

function request(kind, payload) {
	return new Promise(function (resolve, reject) {
		const id = nextId++;
		pending.set(id, { resolve: resolve, reject: reject });
		post({ type: "capability", id: id, request: Object.assign({ kind: kind }, payload) });
	});
}

const api = {
	name: workerData.pluginName,
	version: workerData.pluginVersion,
	config: workerData.config === undefined ? null : workerData.config,
	network: function (url, options) {
		return request("network", { url: url, options: options });
	},
	readFile: function (path) {
		return request("files", { access: "read", path: path });
	},
	writeFile: function (path, content) {
		return request("files", { access: "write", path: path, content: content });
	},
	model: function (role, messages, options) {
		return request("model", { role: role, messages: messages, options: options });
	},
	writeLedger: function (diffs) {
		return request("ledger-write", { diffs: diffs });
	},
	slot: function (name, handler) {
		if (typeof handler !== "function") {
			throw new Error("槽位处理器必须是函数");
		}
		slots.set(name, handler);
		post({ type: "register", kind: "slot", name: name });
	},
	tool: function (definition, phases, handler) {
		if (typeof handler !== "function") {
			throw new Error("工具处理器必须是函数");
		}
		tools.set(definition && definition.name, handler);
		post({
			type: "register",
			kind: "tool",
			definition: definition,
			phases: phases,
		});
	},
	blockType: function (definition) {
		post({ type: "register", kind: "block-type", definition: definition });
	},
	onDispose: function (cleanup) {
		if (typeof cleanup !== "function") {
			throw new Error("卸载回调必须是函数");
		}
		disposes.push(cleanup);
	},
	log: function (message) {
		post({ type: "log", message: String(message) });
	},
};

function invoke(call, name, payload) {
	const handler = call === "slot" ? slots.get(name) : tools.get(name);
	if (typeof handler !== "function") {
		post({
			type: "invoke-result",
			id: payload.id,
			ok: false,
			error: "插件没有注册 " + call + "：" + String(name),
		});
		return;
	}
	Promise.resolve()
		.then(function () {
			return handler(payload.value);
		})
		.then(
			function (value) {
				post({ type: "invoke-result", id: payload.id, ok: true, value: value });
			},
			function (error) {
				post({
					type: "invoke-result",
					id: payload.id,
					ok: false,
					error: errorText(error),
				});
			},
		);
}

parentPort.on("message", function (message) {
	if (!message || typeof message !== "object") return;
	if (message.type === "response") {
		const waiter = pending.get(message.id);
		if (!waiter) return;
		pending.delete(message.id);
		if (message.ok) waiter.resolve(message.value);
		else waiter.reject(new Error(String(message.error)));
		return;
	}
	if (message.type === "invoke") {
		invoke(message.call, message.name, { id: message.id, value: message.payload });
		return;
	}
	if (message.type === "dispose") {
		if (disposed) return;
		disposed = true;
		Promise.resolve()
			.then(async function () {
				for (const cleanup of disposes.splice(0).reverse()) {
					await cleanup();
				}
				post({ type: "disposed" });
				setImmediate(function () {
					process.exit(0);
				});
			})
			.catch(function (error) {
				post({ type: "disposed", error: errorText(error) });
				setImmediate(function () {
					process.exit(0);
				});
			});
	}
});

(async function () {
	try {
		// 插件入口由安装目录在运行时决定，只能用动态 import。
		const loaded = await import(workerData.entryUrl);
		const activate =
			typeof loaded.activate === "function" ? loaded.activate : loaded.default;
		if (typeof activate !== "function") {
			throw new Error("入口模块必须导出 activate 函数或默认导出函数");
		}
		await activate(api, workerData.config === undefined ? null : workerData.config);
		if (disposed) return;
		post({ type: "ready" });
	} catch (error) {
		post({ type: "activation-failed", reason: errorText(error) });
	}
})();
`;
