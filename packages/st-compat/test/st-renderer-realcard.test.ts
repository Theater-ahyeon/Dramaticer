import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { ST_HELPER_TAVERN_EVENTS } from "../src/st-helper-host/events.js";
import {
	buildStCardUiScript,
	createStCardFloorRenderer,
	rewriteStCompatParentRefs,
	wrapStCompatClassicScript,
	wrapStCompatModuleScript,
} from "../src/st-renderer/index.js";

interface FakeEl {
	nodeType: number;
	tagName: string;
	id: string;
	className: string;
	style: Record<string, string>;
	attrs: Record<string, string>;
	children: FakeEl[];
	childNodes: FakeEl[];
	parentNode: FakeEl | null;
	textContent: string;
	listeners: Record<string, Array<(event: unknown) => void>>;
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	appendChild(child: FakeEl): FakeEl;
	removeChild(child: FakeEl): FakeEl;
	querySelector(selector: string): FakeEl | null;
	querySelectorAll(selector: string): FakeEl[];
	addEventListener(type: string, fn: (event: unknown) => void): void;
	removeEventListener(type: string, fn: (event: unknown) => void): void;
	dispatchEvent(event: { type?: string }): boolean;
}

function createFakeDom() {
	function makeEl(tag: string): FakeEl {
		const el: FakeEl = {
			nodeType: 1,
			tagName: tag.toUpperCase(),
			id: "",
			className: "",
			style: {},
			attrs: {},
			children: [],
			childNodes: [],
			parentNode: null,
			textContent: "",
			listeners: {},
			setAttribute(name, value) {
				this.attrs[name] = String(value);
				if (name === "id") this.id = String(value);
				if (name === "class") this.className = String(value);
			},
			getAttribute(name) {
				return Object.prototype.hasOwnProperty.call(this.attrs, name)
					? (this.attrs[name] ?? null)
					: null;
			},
			appendChild(child) {
				child.parentNode = this;
				this.children.push(child);
				this.childNodes.push(child);
				return child;
			},
			removeChild(child) {
				const idx = this.children.indexOf(child);
				if (idx >= 0) this.children.splice(idx, 1);
				const cidx = this.childNodes.indexOf(child);
				if (cidx >= 0) this.childNodes.splice(cidx, 1);
				child.parentNode = null;
				return child;
			},
			querySelector(selector) {
				return this.querySelectorAll(selector)[0] ?? null;
			},
			querySelectorAll(selector) {
				const out: FakeEl[] = [];
				const walk = (node: FakeEl) => {
					for (const child of node.children) {
						if (selector.startsWith("#") && child.id === selector.slice(1)) {
							out.push(child);
						} else if (
							selector.startsWith(".") &&
							child.className.split(/\s+/).includes(selector.slice(1))
						) {
							out.push(child);
						} else if (child.tagName.toLowerCase() === selector.toLowerCase()) {
							out.push(child);
						}
						walk(child);
					}
				};
				walk(this);
				return out;
			},
			addEventListener(type, fn) {
				if (!this.listeners[type]) this.listeners[type] = [];
				this.listeners[type]?.push(fn);
			},
			removeEventListener(type, fn) {
				if (!this.listeners[type]) return;
				this.listeners[type] = (this.listeners[type] ?? []).filter(
					(item) => item !== fn,
				);
			},
			dispatchEvent(event) {
				const list = this.listeners[event.type ?? ""] ?? [];
				for (const fn of [...list]) fn(event);
				return true;
			},
		};
		return el;
	}

	const body = makeEl("body");
	const documentObj = {
		readyState: "complete",
		body,
		createElement: (tag: string) => makeEl(tag),
		getElementById: (id: string) => body.querySelector(`#${id}`),
		querySelector: (selector: string) => body.querySelector(selector),
		querySelectorAll: (selector: string) => body.querySelectorAll(selector),
		addEventListener() {},
		removeEventListener() {},
	};
	return { body, documentObj };
}

describe("重度角色卡实机兼容修复（window.parent 代理、getTavernRegexes、jQuery .load）", () => {
	it("rewriteStCompatParentRefs 改写全局 parent/top 引用，且不误伤字符串、注释、正则与对象属性", () => {
		const input = [
			'const s = "window.parent.document";',
			"// window.top.SillyTavern",
			"/* globalThis.parent.Vue */",
			'const re = /window\\.parent\\/"test"/g;',
			"if (ok) /window\\.top/.test(s);",
			"const ratio = (a + b) / window.parent.innerWidth;",
			"const tpl = `literal window.parent ${window.parent.document.title} / ${globalThis.top.Vue.version}`;",
			"const a = window.parent.SillyTavern.getContext();",
			"const b = window?.top?.TavernHelper;",
			'const c = self["parent"].$;',
			"const d = globalThis['top'].z;",
			"const nested = obj.window.parent.keepMe;",
		].join("\n");

		const out = rewriteStCompatParentRefs(input);
		expect(out).toContain('const s = "window.parent.document";');
		expect(out).toContain("// window.top.SillyTavern");
		expect(out).toContain("/* globalThis.parent.Vue */");
		expect(out).toContain('const re = /window\\.parent\\/"test"/g;');
		expect(out).toContain("if (ok) /window\\.top/.test(s);");
		expect(out).toContain(
			"const ratio = (a + b) / (window.__stParentShim||window).innerWidth;",
		);
		expect(out).toContain(
			"const tpl = `literal window.parent ${(window.__stParentShim||window).document.title} / ${(window.__stParentShim||window).Vue.version}`;",
		);
		expect(out).toContain(
			"const a = (window.__stParentShim||window).SillyTavern.getContext();",
		);
		expect(out).toContain(
			"const b = (window.__stParentShim||window)?.TavernHelper;",
		);
		expect(out).toContain("const c = (window.__stParentShim||window).$;");
		expect(out).toContain("const d = (window.__stParentShim||window).z;");
		expect(out).toContain("const nested = obj.window.parent.keepMe;");

		// ES module 模式：裸 parent.<已知窗口属性> 改写，普通 DOM 局部变量 parent.appendChild 不误伤
		const mod = wrapStCompatModuleScript(
			[
				'import { x } from "./dep.js";',
				"const doc = parent.document;",
				"const st = top.SillyTavern;",
				"const parent = el.parentElement;",
				"parent.appendChild(node);",
			].join("\n"),
		);
		expect(mod).toContain(
			"const doc = (window.__stParentShim||window).document;",
		);
		expect(mod).toContain(
			"const st = (window.__stParentShim||window).SillyTavern;",
		);
		expect(mod).toContain("const parent = el.parentElement;");
		expect(mod).toContain("parent.appendChild(node);");
	});

	it("可变 Proxy __stParentShim 拦截 window.parent.* 读写且绝不触碰真实跨域父窗口", async () => {
		const { documentObj } = createFakeDom();
		let realParentTouched = 0;
		let realParentPosted = 0;
		const makeSecurityError = () => {
			const err = new Error('Blocked a frame with origin "null"');
			err.name = "SecurityError";
			return err;
		};
		const realParent = new Proxy(
			{},
			{
				get(_target, prop) {
					if (prop === "postMessage") {
						return () => {
							realParentPosted += 1;
						};
					}
					realParentTouched += 1;
					throw makeSecurityError();
				},
				set() {
					realParentTouched += 1;
					throw makeSecurityError();
				},
			},
		);

		const windowEvents: Array<{ type: string; listener: unknown }> = [];
		const localMessages: unknown[] = [];
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			Vue: { version: "3.5.0" },
			z: { object: () => "zod-ok" },
			Zod: { object: () => "zod-ok" },
			toastr: { info: () => "toast-ok" },
			$: Object.assign(() => "jq-ok", { fn: { jquery: "3.7.1-shim" } }),
			jQuery: Object.assign(() => "jq-ok", { fn: { jquery: "3.7.1-shim" } }),
			addEventListener(this: unknown, type: string, listener: unknown) {
				if (this === sandboxWindow.__stParentShim) {
					throw new TypeError("Illegal invocation");
				}
				windowEvents.push({ type, listener });
			},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			postMessage(msg: unknown) {
				localMessages.push(msg);
			},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const bootstrap = buildStCardUiScript({
			storyId: "s-real",
			nodeId: "n0",
			characterName: "星澜",
			raw: "开场白正文。",
			mvu: { hp: 100 },
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
			regexEnabled: true,
			tavernRegexes: [
				{
					id: "rx-1",
					name: "状态栏美化",
					findRegex: "/<stat>(.*?)<\\/stat>/g",
					replaceString: "<div>$1</div>",
					enabled: true,
					scope: "character",
				},
			],
		});

		const context = vm.createContext(sandboxWindow);
		vm.runInContext(bootstrap, context);

		const cardScript = wrapStCompatClassicScript(
			"重度面板脚本",
			[
				"if (window.parent === window) throw new Error('expected virtual parent');",
				"const doc = window.parent.document;",
				"const mes = doc.querySelector('.mes_text')?.textContent;",
				"const ctx = window.parent.SillyTavern.getContext();",
				"const vars = globalThis.parent.TavernHelper.getVariables();",
				"const jqVer = self.top.$.fn.jquery;",
				"const zodRes = window.parent.z.object();",
				"const regexes = window.parent.getTavernRegexes({ scope: 'character', enable_state: 'enabled' });",
				"const noGlobal = getTavernRegexes({ scope: 'global' });",
				"window.parent.__cardBooted = true;",
				"window.parent.customBus = { version: 42 };",
				"window.parent.addEventListener('custom-card-evt', () => {});",
				"window.parent.postMessage({ from: 'card' }, '*');",
				"const deepDoc = window.parent.parent.top.document;",
				"const hasBus = 'customBus' in window.parent;",
				"delete window.parent.__cardBooted;",
				"window.__result = {",
				"  mes,",
				"  charName: ctx.name2,",
				"  hp: vars.hp,",
				"  jqVer,",
				"  zodRes,",
				"  regexCount: regexes.length,",
				"  regexName: regexes[0]?.script_name,",
				"  noGlobalCount: noGlobal.length,",
				"  busVersion: parent.customBus?.version,",
				"  sameDeepDoc: deepDoc === doc,",
				"  hasBus,",
				"  deletedFlag: window.parent.__cardBooted === undefined,",
				"  regexEnabledFlag: TavernHelper.isCharacterTavernRegexesEnabled(),",
				"};",
			].join("\n"),
		);

		vm.runInContext(cardScript, context);
		await new Promise((r) => setTimeout(r, 15));

		expect(realParentTouched).toBe(0);
		expect(realParentPosted).toBe(0);
		expect(localMessages).toEqual([{ from: "card" }]);
		expect(windowEvents.some((e) => e.type === "custom-card-evt")).toBe(true);
		expect(sandboxWindow.__result).toEqual({
			mes: "开场白正文。",
			charName: "星澜",
			hp: 100,
			jqVer: "3.7.1-shim",
			zodRes: "zod-ok",
			regexCount: 1,
			regexName: "状态栏美化",
			noGlobalCount: 0,
			busVersion: 42,
			sameDeepDoc: true,
			hasBus: true,
			deletedFlag: true,
			regexEnabledFlag: true,
		});

		// #sheld 不应被 display:none 隐藏，以便重度卡挂在 #sheld 内的组件可见，同时 #chat/#send_form 保持隐藏
		const sheld = documentObj.getElementById("sheld");
		const chat = documentObj.getElementById("chat");
		const form = documentObj.getElementById("send_form");
		expect(sheld?.style.display).not.toBe("none");
		expect(chat?.style.display).toBe("none");
		expect(form?.style.display).toBe("none");
	});

	it("createStCardFloorRenderer 改写楼层 HTML 可执行内联脚本中的 window.parent，且跳过非 JS template/json 脚本", () => {
		const renderer = createStCardFloorRenderer({
			version: 1,
			characterName: "星澜",
			regexEnabled: true,
			helperEnabled: false,
			directHtmlEnabled: true,
			regexes: [],
			scripts: [],
		});
		expect(renderer).not.toBeNull();
		const out = renderer?.render({
			nodeId: "n1",
			raw: [
				'<div id="card">内容</div>',
				'<script type="application/json">{"hint":"window.parent.document"}</script>',
				'<script type="text/x-template" id="tpl"><div>window.parent</div></script>',
				"<script>const d = window.parent.document; const s = parent.SillyTavern;</script>",
			].join("\n"),
			state: {},
		});
		expect(out?.html).toContain(
			'<script type="application/json">{"hint":"window.parent.document"}</script>',
		);
		expect(out?.html).toContain(
			'<script type="text/x-template" id="tpl"><div>window.parent</div></script>',
		);
		expect(out?.html).toContain(
			"<script>const d = (window.__stParentShim||window).document; const s = (window.__stParentShim||window).SillyTavern;</script>",
		);
	});

	it("vendor/jquery-shim.js 支持 $(window).load(fn) 在已加载态异步触发以及 .one/.click 事件简写", async () => {
		const jquerySrc = readFileSync(
			resolve(import.meta.dirname, "../vendor/jquery-shim.js"),
			"utf8",
		);
		const { documentObj } = createFakeDom();
		const winListeners: Record<string, Array<(e: unknown) => void>> = {};
		const win: Record<string, unknown> = {
			document: documentObj,
			addEventListener(type: string, fn: (e: unknown) => void) {
				if (!winListeners[type]) winListeners[type] = [];
				winListeners[type]?.push(fn);
			},
			removeEventListener(type: string, fn: (e: unknown) => void) {
				winListeners[type] = (winListeners[type] ?? []).filter(
					(item) => item !== fn,
				);
			},
			dispatchEvent(event: { type?: string }) {
				for (const fn of winListeners[event.type ?? ""] ?? []) fn(event);
				return true;
			},
		};
		class FakeEvent {
			type: string;
			constructor(type: string) {
				this.type = type;
			}
		}
		const ctx = vm.createContext({
			window: win,
			document: documentObj,
			Event: FakeEvent,
			CustomEvent: FakeEvent,
			Promise,
			WeakMap,
			Object,
			Array,
			String,
			console: { error: () => {}, log: () => {}, warn: () => {} },
		});
		vm.runInContext(jquerySrc, ctx);

		let windowLoadCalls = 0;
		let oneClickCalls = 0;
		let clickCalls = 0;
		const btn = documentObj.createElement("button");
		btn.id = "go";
		documentObj.body.appendChild(btn);

		const $ = win.$ as (target: unknown) => {
			load(fn: () => void): unknown;
			one(evt: string, fn: () => void): unknown;
			click(fn?: () => void): unknown;
		};
		$(win).load(() => {
			windowLoadCalls += 1;
		});
		$("#go").one("click", () => {
			oneClickCalls += 1;
		});
		$("#go").click(() => {
			clickCalls += 1;
		});
		$("#go").click();
		$("#go").click();

		await new Promise((r) => setTimeout(r, 15));
		expect(windowLoadCalls).toBe(1);
		expect(oneClickCalls).toBe(1);
		expect(clickCalls).toBe(2);
	});
});
