import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { ST_HELPER_TAVERN_EVENTS } from "../src/st-renderer/helper-scripts.js";
import {
	buildStCardUiScript,
	wrapStCompatClassicScript,
} from "../src/st-renderer/shim.js";

interface FakeNode {
	nodeType: number;
	tagName: string;
	id: string;
	className: string;
	value: string;
	type: string;
	style: Record<string, string>;
	attributes: Map<string, string>;
	children: FakeNode[];
	parentNode: FakeNode | null;
	listeners: Map<string, Array<(event: unknown) => void>>;
	_textContent: string;
	textContent: string;
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	appendChild(child: FakeNode): FakeNode;
	removeChild(child: FakeNode): FakeNode;
	addEventListener(type: string, fn: (event: unknown) => void): void;
	dispatchEvent(event: { type: string; preventDefault?: () => void }): boolean;
	querySelector(selector: string): FakeNode | null;
	querySelectorAll(selector: string): FakeNode[];
}

function createFakeDom() {
	const mutations: Array<{
		type: string;
		target: FakeNode;
		added: number;
		removed: number;
	}> = [];
	const observers: Array<{
		target: FakeNode;
		cb: (records: unknown[]) => void;
	}> = [];

	function notify(
		target: FakeNode,
		type: string,
		added = 0,
		removed = 0,
	): void {
		const record = { type, target, added, removed };
		mutations.push(record);
		for (const obs of observers) {
			let cur: FakeNode | null = target;
			while (cur !== null) {
				if (cur === obs.target) {
					obs.cb([record]);
					break;
				}
				cur = cur.parentNode;
			}
		}
	}

	function matchSimple(node: FakeNode, selector: string): boolean {
		const s = selector.trim();
		if (s.startsWith("#")) return node.id === s.slice(1);
		if (s.startsWith(".")) {
			const cls = s.slice(1);
			return node.className.split(/\s+/).includes(cls);
		}
		return node.tagName.toLowerCase() === s.toLowerCase();
	}

	function createElement(tag: string): FakeNode {
		const node: FakeNode = {
			nodeType: 1,
			tagName: tag.toUpperCase(),
			id: "",
			className: "",
			value: "",
			type: "",
			style: {},
			attributes: new Map(),
			children: [],
			parentNode: null,
			listeners: new Map(),
			_textContent: "",
			get textContent() {
				if (this.children.length === 0) return this._textContent;
				return this.children.map((c) => c.textContent).join("");
			},
			set textContent(val: string) {
				this._textContent = String(val);
				notify(this, "characterData");
			},
			setAttribute(name: string, value: string) {
				if (name === "id") this.id = value;
				if (name === "class") this.className = value;
				this.attributes.set(name, String(value));
				notify(this, "attributes");
			},
			getAttribute(name: string) {
				if (name === "id") return this.id || null;
				if (name === "class") return this.className || null;
				return this.attributes.get(name) ?? null;
			},
			appendChild(child: FakeNode) {
				if (child.parentNode) child.parentNode.removeChild(child);
				child.parentNode = this;
				this.children.push(child);
				notify(this, "childList", 1, 0);
				return child;
			},
			removeChild(child: FakeNode) {
				const idx = this.children.indexOf(child);
				if (idx >= 0) {
					this.children.splice(idx, 1);
					child.parentNode = null;
					notify(this, "childList", 0, 1);
				}
				return child;
			},
			addEventListener(type: string, fn: (event: unknown) => void) {
				const list = this.listeners.get(type) ?? [];
				list.push(fn);
				this.listeners.set(type, list);
			},
			dispatchEvent(event: { type: string; preventDefault?: () => void }) {
				const list = this.listeners.get(event.type) ?? [];
				for (const fn of list) fn(event);
				return true;
			},
			querySelector(selector: string) {
				return this.querySelectorAll(selector)[0] ?? null;
			},
			querySelectorAll(selector: string) {
				const parts = selector.trim().split(/\s+/);
				const out: FakeNode[] = [];
				const walk = (root: FakeNode, depth: number) => {
					for (const child of root.children) {
						if (matchSimple(child, parts[depth] ?? "")) {
							if (depth === parts.length - 1) out.push(child);
							else walk(child, depth + 1);
						}
						walk(child, depth);
					}
				};
				walk(this, 0);
				return out;
			},
		};
		return node;
	}

	const body = createElement("body");
	const documentObj = {
		body,
		createElement,
		getElementById(id: string): FakeNode | null {
			const walk = (root: FakeNode): FakeNode | null => {
				for (const child of root.children) {
					if (child.id === id) return child;
					const found = walk(child);
					if (found) return found;
				}
				return null;
			};
			return walk(body);
		},
		querySelector(selector: string) {
			return body.querySelector(selector);
		},
		querySelectorAll(selector: string) {
			return body.querySelectorAll(selector);
		},
	};

	class FakeMutationObserver {
		private readonly cb: (records: unknown[]) => void;
		constructor(cb: (records: unknown[]) => void) {
			this.cb = cb;
		}
		observe(target: FakeNode) {
			observers.push({ target, cb: this.cb });
		}
		disconnect() {}
	}

	return { documentObj, body, FakeMutationObserver, mutations };
}

describe("A3 虚拟酒馆 DOM 镜像与安全 parent 代理", () => {
	it("构建 #sheld/#chat/.mes/.mes_text/#send_form/#send_textarea，并在楼层与分支事件时触发 MutationObserver", async () => {
		const { documentObj, FakeMutationObserver } = createFakeDom();
		const messageListeners: Array<(event: unknown) => void> = [];
		const sentMessages: string[] = [];
		const postedToParent: unknown[] = [];

		const parentRef = {
			postMessage(msg: unknown) {
				postedToParent.push(msg);
			},
		};
		const readFloorsResult = {
			messages: [
				{
					message_id: 0,
					nodeId: "n0",
					role: "assistant",
					name: "铃音",
					message: "第一段开场。",
					is_hidden: false,
					swipe_id: 0,
				},
				{
					message_id: 1,
					nodeId: "n1",
					role: "user",
					name: "你",
					message: "向大厅走去。",
					is_hidden: false,
					swipe_id: 0,
				},
			],
		};

		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			MutationObserver: FakeMutationObserver,
			dramaticerBridge: {
				readFloors: async () => readFloorsResult,
				sendMessage: async (text: string) => {
					sentMessages.push(text);
					return null;
				},
			},
			addEventListener(type: string, fn: (event: unknown) => void) {
				if (type === "message") messageListeners.push(fn);
			},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			postMessage() {},
		};

		const script = buildStCardUiScript({
			storyId: "s-a3",
			nodeId: "n0",
			characterName: "铃音",
			raw: "第一段开场。",
			mvu: {},
			floorsWindow: [
				{
					message_id: 0,
					nodeId: "n0",
					role: "assistant",
					name: "铃音",
					message: "第一段开场。",
					is_hidden: false,
					swipe_id: 0,
				},
			],
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});

		const context = vm.createContext({
			window: sandboxWindow,
			self: sandboxWindow,
			document: documentObj,
			parent: parentRef,
			MutationObserver: FakeMutationObserver,
			console: { error: () => {}, log: () => {}, warn: () => {} },
			Promise,
			Set,
			Map,
			JSON,
			Object,
			Array,
			Error,
			String,
			Number,
			Boolean,
			RegExp,
			Math,
			isFinite,
			isNaN,
		});
		vm.runInContext(script, context);

		const sheld = documentObj.getElementById("sheld");
		const chat = documentObj.getElementById("chat");
		const sendForm = documentObj.getElementById("send_form");
		const sendTextarea = documentObj.getElementById("send_textarea");
		expect(sheld?.getAttribute("data-st-virtual-dom")).toBe("true");
		expect(chat).not.toBeNull();
		expect(sendForm).not.toBeNull();
		expect(sendTextarea).not.toBeNull();
		expect(chat?.querySelectorAll(".mes").length).toBe(1);
		expect(chat?.querySelector(".mes_text")?.textContent).toBe("第一段开场。");

		// 挂上 MutationObserver 监听 #chat 变化
		const observedEvents: unknown[] = [];
		const mo = new FakeMutationObserver((records) => {
			observedEvents.push(...records);
		});
		mo.observe(chat as FakeNode);

		// 1) floor:added（无 floorsWindow 时通过 readFloors 拉取并同步 #chat）
		for (const listener of messageListeners) {
			listener({
				source: parentRef,
				data: {
					type: "sandbox:event",
					event: "floor:added",
					payload: { nodeId: "n1" },
				},
			});
		}
		await new Promise((r) => setTimeout(r, 10));
		expect(chat?.querySelectorAll(".mes").length).toBe(2);
		expect(chat?.querySelectorAll(".mes_text")[1]?.textContent).toBe(
			"向大厅走去。",
		);
		expect(observedEvents.length).toBeGreaterThan(0);

		// 2) floor:updated 更新楼层文案
		const beforeUpdateCount = observedEvents.length;
		for (const listener of messageListeners) {
			listener({
				source: parentRef,
				data: {
					type: "sandbox:event",
					event: "floor:updated",
					payload: {
						floorsWindow: [
							...readFloorsResult.messages.slice(0, 1),
							{ ...readFloorsResult.messages[1], message: "改写后的楼层内容" },
						],
					},
				},
			});
		}
		expect(chat?.querySelectorAll(".mes_text")[1]?.textContent).toBe(
			"改写后的楼层内容",
		);
		expect(observedEvents.length).toBeGreaterThan(beforeUpdateCount);

		// 3) branch:switched 切换到较短分支，移除多余 .mes 节点
		for (const listener of messageListeners) {
			listener({
				source: parentRef,
				data: {
					type: "sandbox:event",
					event: "branch:switched",
					payload: {
						floorsWindow: [
							{
								message_id: 0,
								nodeId: "n0-alt",
								role: "assistant",
								name: "铃音",
								message: "另一条分支开场。",
								is_hidden: false,
								swipe_id: 0,
							},
						],
					},
				},
			});
		}
		expect(chat?.querySelectorAll(".mes").length).toBe(1);
		expect(chat?.querySelector(".mes_text")?.textContent).toBe(
			"另一条分支开场。",
		);

		// 4) 通过虚拟 #send_form 提交消息 -> 触发 sendMessage 桥并清空输入框
		(sendTextarea as FakeNode).value = "你好，测试提交";
		(sendForm as FakeNode).dispatchEvent({
			type: "submit",
			preventDefault: () => {},
		});
		await new Promise((r) => setTimeout(r, 10));
		expect(sentMessages).toEqual(["你好，测试提交"]);
		expect((sendTextarea as FakeNode).value).toBe("");
	});

	it("window.__stParentShim 与 wrapStCompatClassicScript 使 parent.document/top.document 降级不崩并捕获异常", async () => {
		const { documentObj } = createFakeDom();
		const posted: Array<Record<string, unknown>> = [];
		const realParent = {
			get document() {
				const err = new Error("Blocked a frame with origin null");
				err.name = "SecurityError";
				throw err;
			},
			postMessage(msg: unknown) {
				posted.push(msg as Record<string, unknown>);
			},
		};
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			Vue: { version: "3.5.0" },
			addEventListener() {},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			postMessage() {},
		};
		const bootstrap = buildStCardUiScript({
			storyId: "s-parent",
			nodeId: "n0",
			characterName: "墨影",
			raw: "测试镜像。",
			mvu: {},
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		const context = vm.createContext({
			window: sandboxWindow,
			self: sandboxWindow,
			document: documentObj,
			parent: realParent,
			top: realParent,
			console: { error: () => {}, log: () => {}, warn: () => {} },
			Promise,
			Set,
			Map,
			JSON,
			Object,
			Array,
			Error,
			String,
			Number,
			Boolean,
			RegExp,
			Math,
			isFinite,
			isNaN,
		});
		vm.runInContext(bootstrap, context);

		const parentShim = sandboxWindow.__stParentShim as Record<string, unknown>;
		expect(parentShim.isVirtualParent).toBe(true);
		expect(parentShim.document).toBe(documentObj);
		expect(parentShim.parent).toBe(parentShim);
		expect(parentShim.top).toBe(parentShim);
		expect((parentShim.Vue as { version: string }).version).toBe("3.5.0");

		// 经典脚本读取 parent.document 与 top.document 正常命中沙箱虚拟 DOM
		const readerScript = wrapStCompatClassicScript(
			"只读挂件",
			[
				'const text = parent.document.querySelector(".mes_text")?.textContent;',
				'const form = top.document.getElementById("send_form");',
				"window.__probeResult = { text, hasForm: Boolean(form) };",
			].join("\n"),
		);
		vm.runInContext(readerScript, context);
		await new Promise((r) => setTimeout(r, 10));
		expect(sandboxWindow.__probeResult).toEqual({
			text: "测试镜像。",
			hasForm: true,
		});

		// 脚本显式抛出运行异常与 SecurityError 均被隔离并上报给宿主诊断卡片，不阻断后续脚本
		const failingScript = wrapStCompatClassicScript(
			"故障脚本",
			'throw new Error("模拟运行异常");',
		);
		const securityScript = wrapStCompatClassicScript(
			"越界脚本",
			'const err = new Error("Blocked cross-origin"); err.name = "SecurityError"; throw err;',
		);
		const survivorScript = wrapStCompatClassicScript(
			"存活脚本",
			'window.__survivor = "ok";',
		);
		vm.runInContext(failingScript, context);
		vm.runInContext(securityScript, context);
		vm.runInContext(survivorScript, context);
		await new Promise((r) => setTimeout(r, 10));

		expect(sandboxWindow.__survivor).toBe("ok");
		expect(
			posted.some(
				(m) =>
					m.type === "floor:runtime-error" &&
					m.scriptName === "故障脚本" &&
					m.code === "script",
			),
		).toBe(true);
		expect(
			posted.some(
				(m) =>
					m.type === "floor:runtime-error" &&
					m.scriptName === "越界脚本" &&
					m.code === "security",
			),
		).toBe(true);
		expect(
			posted.some(
				(m) => m.type === "floor:violation" && m.target === "parent.document",
			),
		).toBe(true);
	});
});
