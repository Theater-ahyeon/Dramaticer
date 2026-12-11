/** 子进程外壳通过 `--eval` 启动；常驻热子进程在独立 `node:vm` 上下文内逐次编译与执行模板。 */
export const SANDBOX_WORKER_SOURCE = String.raw`
"use strict";
if (typeof process.permission !== "object" || process.permission === null) {
	process.stderr.write("ERR_PERMISSION_UNAVAILABLE");
	process.exit(86);
}
for (const key of Object.keys(process.env)) {
	Reflect.deleteProperty(process.env, key);
}
const fs = require("node:fs");
const vm = require("node:vm");
const RPC_FD = 3;
const RPC_HEADER_BYTES = 4;
let cachedEjs = null;
let cachedEjsPath = null;

function errorText(error) {
	return error && typeof error.message === "string" ? error.message : String(error);
}

function readExact(length) {
	const buffer = Buffer.allocUnsafe(length);
	let offset = 0;
	while (offset < length) {
		const read = fs.readSync(RPC_FD, buffer, offset, length - offset, null);
		if (read === 0) throw new Error("沙箱 RPC 通道已关闭");
		offset += read;
	}
	return buffer;
}

function writeAll(buffer) {
	let offset = 0;
	while (offset < buffer.length) {
		offset += fs.writeSync(RPC_FD, buffer, offset, buffer.length - offset);
	}
}

function writeFrame(message, maxBytes) {
	const payload = Buffer.from(JSON.stringify(message), "utf8");
	if (payload.length > maxBytes) throw new Error("沙箱 RPC 消息超过缓冲区上限");
	const frame = Buffer.allocUnsafe(RPC_HEADER_BYTES + payload.length);
	frame.writeUInt32BE(payload.length, 0);
	payload.copy(frame, RPC_HEADER_BYTES);
	writeAll(frame);
}

function callHost(executionId, id, name, argsJson, maxBytes) {
	writeFrame({ type: "call", executionId: executionId, id: id, name: name, argsJson: argsJson }, maxBytes);
	const length = readExact(RPC_HEADER_BYTES).readUInt32BE(0);
	if (length > maxBytes) throw new Error("沙箱 RPC 响应超过缓冲区上限");
	return JSON.parse(readExact(length).toString("utf8"));
}

function finish(message) {
	process.send(message);
}

process.on("message", async function (message) {
	if (!message || message.type !== "execute") return;
	const executionId = message.executionId;
	let api;
	try {
		if (typeof message.ejsPath !== "string") {
			throw new Error("缺少 EJS 模块路径");
		}
		if (cachedEjs === null || cachedEjsPath !== message.ejsPath) {
			cachedEjs = require(message.ejsPath);
			cachedEjsPath = message.ejsPath;
		}
		const ejs = cachedEjs;
		const context = vm.createContext({});
		api = vm.runInContext(message.bootstrap, context)({
			maxCallBytes: message.maxCallBytes,
			allowedNames: message.allowedNames,
			callHost: function (id, name, argsJson) {
				return callHost(executionId, id, name, argsJson, message.responseBytes);
			},
			compile: function (text) {
				return ejs
					.compile(text, {
						client: true,
						compileDebug: true,
						async: true,
						cache: false,
						localsName: "locals",
					})
					.toString();
			},
		});
	} catch (error) {
		finish({
			type: "done",
			executionId: executionId,
			error: { name: "Error", message: "沙箱初始化失败：" + errorText(error) },
		});
		return;
	}
	try {
		const output = await api.run(
			message.template,
			message.variablesJson,
			message.source,
			message.escape,
		);
		const text = String(output);
		if (Buffer.byteLength(text, "utf8") > message.responseBytes) {
			throw new Error("模板输出超过沙箱返回值上限");
		}
		finish({ type: "done", executionId: executionId, output: text });
	} catch (error) {
		finish({
			type: "done",
			executionId: executionId,
			error: {
				name: (error && error.name) || "Error",
				message: errorText(error),
			},
		});
	}
});
`;
