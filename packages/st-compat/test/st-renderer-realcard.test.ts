import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { ST_HELPER_TAVERN_EVENTS } from "../src/st-renderer/helper-scripts.js";
import {
	buildStCardUiScript,
	createStCardFloorRenderer,
	readStVendorAssets,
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
	remove(): void;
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
			remove() {
				if (this.parentNode) this.parentNode.removeChild(this);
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
		sandboxWindow.URL = URL;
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

	it("createStCardFloorRenderer 改写楼层 HTML 可执行内联脚本中的 window.parent，且跳过非 JS template/json 脚本", async () => {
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
		const out = await renderer?.render({
			nodeId: "n1",
			raw: [
				'<div id="card">内容</div>',
				'<script type="application/json">{"hint":"window.parent.document"}</script>',
				'<script type="text/x-template" id="tpl"><div>window.parent</div></script>',
				"<script>const d = window.parent.document; const s = parent.SillyTavern;</script>",
			].join("\n"),
			blocks: [],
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

	it("vendor/zod-shim.js 支持 .loose()、z.z/z.default/z.core 以及全部具名 Zod* 类的 instanceof 与 .unwrap()", () => {
		const zodSrc = readFileSync(
			resolve(import.meta.dirname, "../vendor/zod-shim.js"),
			"utf8",
		);
		const win: Record<string, unknown> = {};
		win.window = win;
		win.globalThis = win;
		const ctx = vm.createContext(win);
		vm.runInContext(zodSrc, ctx);

		// biome-ignore lint/suspicious/noExplicitAny: 验证动态加载的 zod-shim 全局 API 形状
		const z = win.z as any;
		expect(z.z).toBe(z);
		expect(z.default).toBe(z);
		expect(z.core.ZodObject).toBe(z.ZodObject);
		expect(z.core.$ZodObject).toBe(z.ZodObject);

		const looseSchema = z
			.object({ hp: z.number() })
			.describe("角色数值")
			.loose();
		expect(looseSchema instanceof z.ZodType).toBe(true);
		expect(looseSchema instanceof z.ZodObject).toBe(true);
		expect(looseSchema instanceof z.core.$ZodObject).toBe(true);
		expect(looseSchema.parse({ hp: 80, extraField: "keep" })).toEqual({
			hp: 80,
			extraField: "keep",
		});

		expect(z.string() instanceof z.ZodString).toBe(true);
		expect(z.string() instanceof z.ZodObject).toBe(false);
		expect(z.number() instanceof z.ZodNumber).toBe(true);
		expect(z.boolean() instanceof z.ZodBoolean).toBe(true);
		expect(z.array(z.string()) instanceof z.ZodArray).toBe(true);
		expect(z.record(z.string(), z.number()) instanceof z.ZodRecord).toBe(true);
		expect(z.enum(["a", "b"]) instanceof z.ZodEnum).toBe(true);
		expect(z.union([z.string(), z.number()]) instanceof z.ZodUnion).toBe(true);
		expect(z.literal("ok") instanceof z.ZodLiteral).toBe(true);
		expect(z.tuple([z.string()]) instanceof z.ZodTuple).toBe(true);

		const opt = z.string().optional();
		const def = z.number().default(1);
		const nul = z.boolean().nullable();
		const eff = z.string().transform((s: string) => s.trim());
		expect(opt instanceof z.ZodOptional).toBe(true);
		expect(def instanceof z.ZodDefault).toBe(true);
		expect(nul instanceof z.ZodNullable).toBe(true);
		expect(eff instanceof z.ZodEffects).toBe(true);
		expect(opt.unwrap() instanceof z.ZodString).toBe(true);
		expect(def.unwrap() instanceof z.ZodNumber).toBe(true);
		expect(nul.unwrap() instanceof z.ZodBoolean).toBe(true);
	});

	it("renderer.ts 完整保护大体积围栏 HTML 内联 <script>（含 MVU 标签/文档壳/反引号/</script> 字面量）", async () => {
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
		const bigRaw = [
			"<UpdateVariable>外层隐藏变量应被剥离</UpdateVariable>",
			"```html",
			"<!DOCTYPE html>",
			"<html>",
			"<head><style>body { color: inherit; }</style></head>",
			"<body>",
			'<div id="hud">正文</div>',
			"<script>",
			'const mvuTag = "<UpdateVariable>保留在脚本内</UpdateVariable><JSONPatch>[]</JSONPatch><StatusPlaceHolderImpl/>";',
			'const shellStr = "<!DOCTYPE html><html><body>保留在脚本内</body></html>";',
			'const closeStr = "</script>";',
			'const rawFence = "```\\n内部反引号围栏\\n```";',
			"const fencedTpl = `\n\\`\\`\\`\n模板反引号\n\\`\\`\\`\n</script>\n`;",
			"const re = /<\\/script>/gi;",
			"const charName = window.parent.SillyTavern.getContext().name2;",
			"return { mvuTag, shellStr, closeStr, rawFence, fencedTpl, hasRe: re instanceof RegExp, charName };",
			"</script>",
			"</body>",
			"</html>",
			"```",
		].join("\n");

		const out = await renderer?.render({
			nodeId: "n-big",
			raw: bigRaw,
			blocks: [],
			state: {},
		});
		const html = out?.html ?? "";
		// 外层 MVU 标签、文档壳与 Markdown 围栏被清理，绝不残留裸 ```
		expect(html).not.toContain("外层隐藏变量应被剥离");
		expect(html).not.toContain("```html");
		expect(html).not.toMatch(/<\/div>\s*```|```<\/div>/);
		expect(html).toContain('<div id="hud">正文</div>');

		// 模拟浏览器 innerHTML 按首个裸 </script> 切分：应一次切到真正的闭合标签，且内部无 <br>、语法 100% 合法
		const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
		expect(scriptMatch).not.toBeNull();
		const scriptBody = scriptMatch?.[1] ?? "";
		expect(scriptBody).not.toContain("<br>");
		expect(scriptBody).toContain("保留在脚本内");
		expect(scriptBody).toContain("(window.__stParentShim||window).SillyTavern");

		const fn = new Function("window", scriptBody);
		const evalResult = fn({
			__stParentShim: {
				SillyTavern: { getContext: () => ({ name2: "星澜" }) },
			},
		}) as Record<string, unknown>;
		expect(evalResult.mvuTag).toBe(
			"<UpdateVariable>保留在脚本内</UpdateVariable><JSONPatch>[]</JSONPatch><StatusPlaceHolderImpl/>",
		);
		expect(evalResult.shellStr).toBe(
			"<!DOCTYPE html><html><body>保留在脚本内</body></html>",
		);
		expect(evalResult.closeStr).toBe("</script>");
		expect(String(evalResult.fencedTpl)).toContain("```");
		expect(String(evalResult.fencedTpl)).toContain("</script>");
		expect(evalResult.hasRe).toBe(true);
		expect(evalResult.charName).toBe("星澜");
	});

	it("parentProxy 仅白名单转发运行期全局避免自递归爆栈，并暴露 getTavernHelperVersion / replaceScriptButtons / powerUserSettings", async () => {
		const { documentObj } = createFakeDom();
		const realParent = {
			postMessage() {},
		};
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			addEventListener() {},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			postMessage() {},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;
		sandboxWindow.URL = URL;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const bootstrap = buildStCardUiScript({
			storyId: "s-no-recurse",
			nodeId: "n0",
			characterName: "墨影",
			raw: "测试。",
			mvu: {},
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		const context = vm.createContext(sandboxWindow);
		vm.runInContext(bootstrap, context);

		const script = wrapStCompatClassicScript(
			"防递归与全局补齐验证",
			[
				"window.cardInit = function () {",
				"  if (window.parent !== window && typeof window.parent.cardInit === 'function') {",
				"    return window.parent.cardInit();",
				"  }",
				"  return 'no-infinite-recursion';",
				"};",
				"const initRes = window.cardInit();",
				"const inParent = 'cardInit' in window.parent;",
				"const ver1 = getTavernHelperVersion();",
				"const ver2 = TavernHelper.getTavernHelperVersion();",
				"const ver3 = window.parent.getTavernHelperVersion();",
				"const btns = replaceScriptButtons([{ name: '状态', visible: true }]);",
				"const ctxPower = SillyTavern.getContext().powerUserSettings;",
				"const winPower = window.power_user;",
				"const parentPower = window.parent.power_user;",
				"window.__r2Check = {",
				"  initRes,",
				"  inParent,",
				"  ver1,",
				"  ver2,",
				"  ver3,",
				"  btnCount: btns.length,",
				"  ctxAutoFix: ctxPower.auto_fix_generated_markdown,",
				"  winAutoFix: winPower.auto_fix_generated_markdown,",
				"  parentAutoFix: parentPower.auto_fix_generated_markdown,",
				"};",
			].join("\n"),
		);
		vm.runInContext(script, context);
		await new Promise((r) => setTimeout(r, 15));

		expect(sandboxWindow.__r2Check).toEqual({
			initRes: "no-infinite-recursion",
			inParent: false,
			ver1: "4.13.0",
			ver2: "4.13.0",
			ver3: "4.13.0",
			btnCount: 1,
			ctxAutoFix: false,
			winAutoFix: false,
			parentAutoFix: false,
		});
	});

	it("SillyTavern 顶层与 getContext 镜像持久化函数供 _.debounce 使用，支持 getScriptId / appendInexistentScriptButtons 且猴补与事件桥不爆栈", async () => {
		const { documentObj } = createFakeDom();
		const realParent = { postMessage() {} };
		let nativeFetchCalls = 0;
		const winListeners: Record<string, Array<(e: unknown) => void>> = {};
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			fetch: () => {
				nativeFetchCalls += 1;
				return Promise.resolve("native-fetch");
			},
			addEventListener(type: string, fn: (e: unknown) => void) {
				if (!winListeners[type]) winListeners[type] = [];
				winListeners[type]?.push(fn);
			},
			removeEventListener() {},
			dispatchEvent(event: { type?: string }) {
				for (const fn of winListeners[event.type ?? ""] ?? []) fn(event);
				return true;
			},
			postMessage() {},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;
		sandboxWindow.URL = URL;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const bootstrap = buildStCardUiScript({
			storyId: "s-r3-final",
			nodeId: "n0",
			characterName: "星澜",
			raw: "测试。",
			mvu: { hp: 88 },
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		const context = vm.createContext(sandboxWindow);
		vm.runInContext(bootstrap, context);

		const script = wrapStCompatClassicScript(
			"重度卡终极探针",
			[
				"const fakeDebounce = (fn) => { if (typeof fn !== 'function') throw new TypeError('Expected a function'); return fn; };",
				"const ctx = SillyTavern.getContext();",
				"fakeDebounce(SillyTavern.saveChat);",
				"fakeDebounce(SillyTavern.saveSettingsDebounced);",
				"fakeDebounce(SillyTavern.saveMetadata);",
				"fakeDebounce(SillyTavern.updateMessageBlock);",
				"fakeDebounce(SillyTavern.reloadCurrentChat);",
				"fakeDebounce(ctx.saveChat);",
				"fakeDebounce(ctx.saveChatConditional);",
				"fakeDebounce(ctx.saveChatDebounced);",
				"fakeDebounce(ctx.saveSettingsDebounced);",
				"fakeDebounce(ctx.saveMetadata);",
				"fakeDebounce(ctx.saveMetadataDebounced);",
				"fakeDebounce(ctx.updateMessageBlock);",
				"fakeDebounce(ctx.reloadCurrentChat);",
				"fakeDebounce(window.saveSettingsDebounced);",
				"fakeDebounce(window.parent.saveChat);",
				"const topAutoFix = SillyTavern.powerUserSettings.auto_fix_generated_markdown;",
				"const sid = getScriptId();",
				"const sname = TavernHelper.getScriptName();",
				"replaceScriptButtons([{ name: '状态', visible: true }]);",
				"const mergedBtns = appendInexistentScriptButtons([{ name: '状态', visible: false }, { name: '背包', visible: true }]);",
				// 模拟卡片猴补 window.getVariables / window.Mvu / window.fetch 转发给 window.parent，必须命中固化原实现不爆栈
				"window.getVariables = () => window.parent.getVariables();",
				"window.Mvu = { getMvuData: () => window.parent.Mvu.getMvuData() };",
				"window.fetch = (...args) => window.parent.fetch(...args);",
				"const varsAfterPatch = window.getVariables();",
				"const mvuAfterPatch = window.Mvu.getMvuData();",
				"const fetchAfterPatch = await window.fetch('https://example.com');",
				// 模拟事件互转桥不爆栈
				"let pingCount = 0;",
				"eventOn('ping-loop', () => { pingCount += 1; window.parent.eventEmit('ping-loop'); });",
				"eventEmit('ping-loop');",
				"let domEvtCount = 0;",
				"window.addEventListener('loop-dom', (e) => { domEvtCount += 1; window.parent.dispatchEvent(e); });",
				"window.dispatchEvent({ type: 'loop-dom' });",
				"window.__r3Check = {",
				"  topAutoFix,",
				"  sid,",
				"  sname,",
				"  btnNames: mergedBtns.map((b) => b.name),",
				"  hp1: varsAfterPatch.hp,",
				"  hp2: mvuAfterPatch.stat_data.hp,",
				"  fetchAfterPatch,",
				"  pingBounded: pingCount > 0 && pingCount <= 8,",
				"  domEvtBounded: domEvtCount > 0 && domEvtCount <= 3,",
				"};",
			].join("\n"),
			"script-id-004",
		);
		vm.runInContext(script, context);
		await new Promise((r) => setTimeout(r, 20));

		expect(nativeFetchCalls).toBe(1);
		expect(sandboxWindow.__r3Check).toEqual({
			topAutoFix: false,
			sid: "script-id-004",
			sname: "重度卡终极探针",
			btnNames: ["状态", "背包"],
			hp1: 88,
			hp2: 88,
			fetchAfterPatch: "native-fetch",
			pingBounded: true,
			domEvtBounded: true,
		});
	});

	it("readStVendorAssets().yamlJs 提供离线 window.YAML / window.jsyaml 完整解析、序列化与 parseDocument", () => {
		const assets = readStVendorAssets();
		expect(assets.yamlJs.byteLength).toBeGreaterThan(2_000);
		const win: Record<string, unknown> = {};
		win.window = win;
		win.globalThis = win;
		vm.runInContext(assets.yamlJs.toString("utf8"), vm.createContext(win));

		// biome-ignore lint/suspicious/noExplicitAny: 验证动态加载的 yaml-shim 全局对象
		const YAML = win.YAML as any;
		// biome-ignore lint/suspicious/noExplicitAny: 验证动态加载的 jsyaml 全局对象
		const jsyaml = win.jsyaml as any;
		expect(typeof YAML.parse).toBe("function");
		expect(typeof YAML.stringify).toBe("function");
		expect(typeof YAML.parseDocument).toBe("function");
		expect(typeof jsyaml.load).toBe("function");

		const sample = [
			"---",
			"# MVU 状态快照",
			"defaults: &base",
			"  camp: 雾港",
			"角色:",
			"  <<: *base",
			"  好感度: 65",
			"  体力: 98.5",
			"  存活: true",
			"  备注: |",
			"    第一行说明",
			"    第二行说明",
			'  标题: "带冒号: 和 # 号"',
			"背包:",
			"  - 名称: 怀表",
			"    数量: 1",
			"  - 名称: 钥匙",
			"    数量: 2",
			"标签: [调查, 潜行]",
			"空项: null",
		].join("\n");

		const parsed = YAML.parse(sample);
		expect(parsed).toEqual({
			defaults: { camp: "雾港" },
			角色: {
				camp: "雾港",
				好感度: 65,
				体力: 98.5,
				存活: true,
				备注: "第一行说明\n第二行说明\n",
				标题: "带冒号: 和 # 号",
			},
			背包: [
				{ 名称: "怀表", 数量: 1 },
				{ 名称: "钥匙", 数量: 2 },
			],
			标签: ["调查", "潜行"],
			空项: null,
		});

		const dumped = YAML.stringify(parsed);
		expect(YAML.parse(dumped)).toEqual(parsed);
		expect(jsyaml.load(jsyaml.dump({ a: 1, b: ["x", "y"] }))).toEqual({
			a: 1,
			b: ["x", "y"],
		});

		const doc = YAML.parseDocument(sample);
		expect(doc.errors).toEqual([]);
		expect(doc.getIn(["角色", "好感度"])).toBe(65);
		doc.setIn(["角色", "好感度"], 80);
		expect(doc.toJS().角色.好感度).toBe(80);
		expect(YAML.parse(doc.toString()).角色.好感度).toBe(80);
	});

	it("parentProxy.Function / eval 终结 new host.Function 跳板递归并同步自定义宿主属性，且支持 eventOnButton / getButtonEvent", async () => {
		const { documentObj } = createFakeDom();
		const realParent = { postMessage() {} };
		const localMessages: unknown[] = [];
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			addEventListener() {},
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
		sandboxWindow.URL = URL;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const bootstrap = buildStCardUiScript({
			storyId: "s-trampoline",
			nodeId: "n0",
			characterName: "星澜",
			raw: "测试。",
			mvu: { hp: 100 },
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		const context = vm.createContext(sandboxWindow);
		vm.runInContext(bootstrap, context);

		const script = wrapStCompatClassicScript(
			"重度卡跳板与按钮事件测试",
			[
				"let installRuns = 0;",
				"function installDataManager() {",
				"  const host = window.parent?.SillyTavern ? window.parent : window;",
				"  if (host !== window) {",
				"    new host.Function('return (' + installDataManager.toString() + ')()')();",
				"    return;",
				"  }",
				"  window.__dataManager = { ready: true, name: window.SillyTavern.getContext().name2 };",
				"}",
				"installDataManager();",
				"const shadowed = new window.parent.Function('window', 'return window.v')({ v: 99 });",
				"const evalSame = window.parent.eval('const h = window.parent; h === window');",
				"const btnCalls = [];",
				"const handle = eventOnButton('刷新状态', (payload) => btnCalls.push(payload));",
				"const evtName = getButtonEvent('刷新状态');",
				"TavernHelper.eventEmit(evtName, { step: 1 });",
				"handle.stop();",
				"TavernHelper.eventEmit(evtName, { step: 2 });",
				"const sortEl = document.getElementById('world_info_sort_order');",
				"const dispatched = Boolean(sortEl && sortEl.dispatchEvent({ type: 'change' }));",
				"const resolvedUrl = new URL('/assets/test.js', window.parent.location.href);",
				"const trampolineUrlPath = new window.parent.Function('return new URL(\"/inner\", location.href).pathname')();",
				"const initialLore = getLorebookSettings();",
				"const updatedLore = setLorebookSettings({ scan_depth: 6, recursive: false });",
				"const updatedLoreRead = TavernHelper.getLorebookSettings();",
				"window.parent.postMessage({ ok: true }, '*');",
				"window.__r4Check = {",
				"  hostMgr: window.parent.__dataManager,",
				"  winMgr: window.__dataManager,",
				"  sameRef: window.parent.__dataManager === window.__dataManager,",
				"  shadowed,",
				"  evalSame,",
				"  isVirtual: window.parent.isVirtualParent,",
				"  openBlocked: window.parent.open('https://example.com') === null,",
				"  btnCalls,",
				"  dispatched,",
				"  locHost: window.parent.location.hostname,",
				"  locProto: window.parent.location.protocol,",
				"  resolvedPath: resolvedUrl.pathname,",
				"  trampolineUrlPath,",
				"  initialScanDepth: initialLore.scan_depth,",
				"  updatedScanDepth: updatedLore.scan_depth,",
				"  updatedRecursive: updatedLoreRead.recursive,",
				"};",
			].join("\n"),
			"script-r4",
		);
		vm.runInContext(script, context);
		await new Promise((r) => setTimeout(r, 20));

		expect(localMessages).toEqual([{ ok: true }]);
		expect(sandboxWindow.__r4Check).toEqual({
			hostMgr: { ready: true, name: "星澜" },
			winMgr: { ready: true, name: "星澜" },
			sameRef: true,
			shadowed: 99,
			evalSame: true,
			isVirtual: true,
			openBlocked: true,
			btnCalls: [{ step: 1 }],
			dispatched: true,
			locHost: "sandbox.local",
			locProto: "https:",
			resolvedPath: "/assets/test.js",
			trampolineUrlPath: "/inner",
			initialScanDepth: 2,
			updatedScanDepth: 6,
			updatedRecursive: false,
		});
	});

	it("FloorFrame 与 StorySandboxHost 均拦截 parentProxy 自递归、动态事件互发、VirtualParentFunction 递归与 jQuery trigger 重入不爆栈", async () => {
		const { documentObj } = createFakeDom();
		const realParent = { postMessage() {} };
		const winListeners: Record<string, Array<(e: unknown) => void>> = {};
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			Event: class {
				type: string;
				constructor(type: string) {
					this.type = type;
				}
			},
			CustomEvent: class {
				type: string;
				detail: unknown;
				constructor(type: string, init?: { detail?: unknown }) {
					this.type = type;
					this.detail = init?.detail;
				}
			},
			addEventListener(type: string, fn: (e: unknown) => void) {
				if (!winListeners[type]) winListeners[type] = [];
				winListeners[type]?.push(fn);
			},
			removeEventListener() {},
			dispatchEvent(event: { type?: string }) {
				for (const fn of winListeners[event.type ?? ""] ?? []) fn(event);
				return true;
			},
			postMessage() {},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;
		sandboxWindow.URL = URL;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const context = vm.createContext(sandboxWindow);
		const jquerySrc = readFileSync(
			resolve(import.meta.dirname, "../vendor/jquery-shim.js"),
			"utf8",
		);
		vm.runInContext(jquerySrc, context);
		const bootstrap = buildStCardUiScript({
			storyId: "s-floor-recursion-guard",
			nodeId: "n1",
			characterName: "星澜",
			raw: "测试。",
			mvu: {},
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		vm.runInContext(bootstrap, context);

		// 验证 FloorFrame 内联脚本中的裸 parent.Function / parent.YAML 会一并改写到 __stParentShim
		const renderer = createStCardFloorRenderer({
			version: 1,
			characterName: "星澜",
			regexEnabled: true,
			helperEnabled: false,
			directHtmlEnabled: true,
			regexes: [],
			scripts: [],
		});
		const floorHtml =
			(
				await renderer?.render({
					nodeId: "n1",
					raw: '<div id="card"><script>const fn = new parent.Function("return 1"); const y = parent.YAML;</script></div>',
					blocks: [],
					state: {},
				})
			)?.html ?? "";
		expect(floorHtml).toContain("(window.__stParentShim||window).Function");
		expect(floorHtml).toContain("(window.__stParentShim||window).YAML");

		const script = wrapStCompatClassicScript(
			"重入防爆栈护栏验证",
			[
				// 1. 自定义宿主函数经 parentProxy 自递归（window !== window.parent）必须在深度上限内截断，不抛出 RangeError
				"let selfTrampolineHits = 0;",
				"window.parent.customBridge = function () {",
				"  selfTrampolineHits += 1;",
				"  if (window !== window.parent && typeof window.parent.customBridge === 'function') {",
				"    return window.parent.customBridge();",
				"  }",
				"  return 'done';",
				"};",
				"window.parent.customBridge();",
				"const stableRef = window.parent.customBridge === window.parent.customBridge;",
				// 2. 卡片覆写 window[prop] 后再写 parent[prop]，绝不反向覆写 window[prop] 造成自环
				"window.parent.hookTarget = () => 'base';",
				"const prevBase = window.hookTarget;",
				"let monkeyCalls = 0;",
				"window.hookTarget = () => { monkeyCalls += 1; return prevBase() + '+patched'; };",
				"window.parent.hookTarget = () => window.hookTarget();",
				"const monkeyResult = window.parent.hookTarget();",
				// 3. 动态事件名链式 eventEmit 必须受全局总深度上限拦截
				"let dynamicEmitHits = 0;",
				"function chainEmit(n) {",
				"  eventOn('dyn:' + n, () => {",
				"    dynamicEmitHits += 1;",
				"    chainEmit(n + 1);",
				"    eventEmit('dyn:' + (n + 1));",
				"  });",
				"}",
				"chainEmit(0);",
				"eventEmit('dyn:0');",
				// 4. VirtualParentFunction 递归深度拦截
				"let evalHits = 0;",
				"window.parent.__tickEval = () => { evalHits += 1; };",
				"const recEval = new window.parent.Function('fn', 'window.__tickEval(); return fn(fn);');",
				"recEval(recEval);",
				// 5. jQuery trigger 同元素同步重入拦截
				"const btn = document.createElement('button');",
				"btn.id = 'loop-btn';",
				"document.body.appendChild(btn);",
				"let jqTriggerHits = 0;",
				"$('#loop-btn').on('customLoop', () => { jqTriggerHits += 1; $('#loop-btn').trigger('customLoop'); });",
				"$('#loop-btn').trigger('customLoop');",
				"window.__guardCheck = {",
				"  selfTrampolineBounded: selfTrampolineHits > 0 && selfTrampolineHits <= 24,",
				"  stableRef,",
				"  monkeyResult,",
				"  monkeyCalls,",
				"  dynamicEmitBounded: dynamicEmitHits > 0 && dynamicEmitHits <= 24,",
				"  evalBounded: evalHits > 0 && evalHits <= 24,",
				"  jqTriggerBounded: jqTriggerHits > 0 && jqTriggerHits <= 8,",
				"};",
			].join("\n"),
		);
		vm.runInContext(script, context);
		await new Promise((r) => setTimeout(r, 20));

		expect(sandboxWindow.__guardCheck).toEqual({
			selfTrampolineBounded: true,
			stableRef: true,
			monkeyResult: "base+patched",
			monkeyCalls: 1,
			dynamicEmitBounded: true,
			evalBounded: true,
			jqTriggerBounded: true,
		});
	});

	it("动态 <script> 注入型跨帧跳板（host.document.head.appendChild）自动切入虚拟父域一次安装完成且具备同步注入深度兜底", async () => {
		const { documentObj } = createFakeDom();
		const realParent = { postMessage() {} };
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			addEventListener() {},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			postMessage() {},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;
		sandboxWindow.URL = URL;
		sandboxWindow.console = { error: () => {}, log: () => {}, warn: () => {} };

		const context = vm.createContext(sandboxWindow);
		// 模拟真实 Chromium：head.appendChild(<script>) 同步执行非阻断类型内联脚本
		const head = documentObj.createElement("head");
		const origHeadAppend = head.appendChild.bind(head);
		head.appendChild = (child) => {
			const res = origHeadAppend(child);
			const tag = String(child.tagName || "").toUpperCase();
			const rawType = child.getAttribute("type") ?? "";
			const isBlocked = rawType === "application/x-st-blocked-recursion";
			if (
				tag === "SCRIPT" &&
				!isBlocked &&
				child.textContent.trim().length > 0
			) {
				vm.runInContext(child.textContent, context);
			}
			return res;
		};
		(documentObj as unknown as Record<string, unknown>).head = head;

		const bootstrap = buildStCardUiScript({
			storyId: "s-script-trampoline",
			nodeId: "n0",
			characterName: "星澜",
			raw: "测试。",
			mvu: { score: 42 },
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		vm.runInContext(bootstrap, context);

		const script = wrapStCompatClassicScript(
			"script 注入型跳板测试",
			[
				"window.__installCalls = 0;",
				"function installChatPersistence() {",
				"  const host = window.parent && window.parent.SillyTavern ? window.parent : window;",
				"  if (host !== window) {",
				"    const s = host.document.createElement('script');",
				"    s.textContent = '(' + installChatPersistence.toString() + ')();';",
				"    host.document.head.appendChild(s);",
				"    s.remove();",
				"    return;",
				"  }",
				"  window.__installCalls = (window.__installCalls || 0) + 1;",
				"  window.__chatPersistence = { installed: true, char: window.SillyTavern.getContext().name2 };",
				"}",
				"installChatPersistence();",
				// 极端病理脚本：无条件同步自注入，必须被深度上限（8）安全截断而不爆栈
				"window.__pathologicalRuns = 0;",
				"window.selfInjectForever = function selfInjectForever() {",
				"  window.__pathologicalRuns += 1;",
				"  const s = document.createElement('script');",
				"  s.textContent = 'window.selfInjectForever();';",
				"  document.head.appendChild(s);",
				"};",
				"window.selfInjectForever();",
				"window.__scriptTrampolineCheck = {",
				"  installCalls: window.parent.__installCalls,",
				"  installedInHost: window.parent.__chatPersistence,",
				"  installedInWin: window.__chatPersistence,",
				"  sameObj: window.parent.__chatPersistence === window.__chatPersistence,",
				"  pathologicalBounded: window.__pathologicalRuns > 0 && window.__pathologicalRuns <= 9,",
				"};",
			].join("\n"),
			"script-trampoline-01",
		);
		vm.runInContext(script, context);
		await new Promise((r) => setTimeout(r, 20));

		expect(sandboxWindow.__scriptTrampolineCheck).toEqual({
			installCalls: 1,
			installedInHost: { installed: true, char: "星澜" },
			installedInWin: { installed: true, char: "星澜" },
			sameObj: true,
			pathologicalBounded: true,
		});
	});

	it("支持间接 win.top/host.top 安全改写、外部 Lodash _.update(realParent) 重定向、可变 chatMetadata/msg.extra、loadWorldInfo、POPUP_TYPE 与双参 replaceScriptButtons 渲染", async () => {
		const { body, documentObj } = createFakeDom();
		const hostRoot = documentObj.createElement("div");
		hostRoot.setAttribute("id", "st-host-root");
		body.appendChild(hostRoot);

		let realParentTouched = 0;
		const makeSecErr = () => {
			const err = new Error('Blocked a frame with origin "null"');
			err.name = "SecurityError";
			return err;
		};
		const realParent = new Proxy(
			{},
			{
				get(_t, prop) {
					if (prop === "postMessage") return () => {};
					realParentTouched += 1;
					throw makeSecErr();
				},
				set() {
					realParentTouched += 1;
					throw makeSecErr();
				},
			},
		);

		const lodashStub = {
			update(
				obj: Record<string, unknown>,
				key: string,
				updater: (cur: unknown) => unknown,
			) {
				obj[key] = updater(obj[key]);
				return obj;
			},
		};
		const sandboxWindow: Record<string, unknown> = {
			document: documentObj,
			_: lodashStub,
			innerWidth: 900,
			innerHeight: 700,
			dramaticerBridge: {
				readLore: async () => ({
					entries: [
						{
							id: "l1",
							name: "世界设定",
							content: "城邦规则",
							constant: true,
							keywords: ["城邦"],
							disabled: false,
						},
					],
				}),
			},
			addEventListener() {},
			removeEventListener() {},
			dispatchEvent: () => true,
			postMessage() {},
		};
		sandboxWindow.window = sandboxWindow;
		sandboxWindow.self = sandboxWindow;
		sandboxWindow.globalThis = sandboxWindow;
		sandboxWindow.parent = realParent;
		sandboxWindow.top = realParent;

		const context = vm.createContext(sandboxWindow);
		const bootstrap = buildStCardUiScript({
			storyId: "story-heavy-compat",
			nodeId: "n0",
			characterName: "汐音",
			raw: "初始楼层",
			mvu: { hp: 80 },
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});
		vm.runInContext(bootstrap, context);

		// 1) 外部 CDN 脚本（未静态改写）调用 _.update(realParent, "Mvu", ...) 不触碰真实父窗口
		(
			sandboxWindow._ as {
				update: (
					o: unknown,
					k: string,
					u: (c: Record<string, unknown>) => Record<string, unknown>,
				) => void;
			}
		).update(realParent, "Mvu", (cur) => ({ ...cur, externalLoaded: true }));

		// 2) 间接 win.top / host.top、chatMetadata、chat[0].extra、loadWorldInfo、POPUP_TYPE、双参 replaceScriptButtons
		const cardScript = wrapStCompatClassicScript(
			"重度兼容综合测试",
			[
				"function boot(win) {",
				"  const topWin = (win && win.top) || (win && win.parent) || win;",
				"  topWin.CARD_RUNTIME = { ok: true };",
				"  const host = { top: win.top };",
				"  const readBack = host.top.CARD_RUNTIME?.ok === true;",
				"  delete host.top.CARD_RUNTIME;",
				"  const plainRect = { top: 42, parent: 'keep' };",
				"  const rectTop = plainRect.top;",
				"  const plainParent = plainRect.parent;",
				"  plainRect.top = 99;",
				"  return { readBack, deleted: topWin.CARD_RUNTIME === undefined, rectTop, plainParent, mutatedTop: plainRect.top };",
				"}",
				"const indirect = boot(window);",
				"const ctx = SillyTavern.getContext();",
				"ctx.chatMetadata.phone = { groups: ['A'] };",
				"ctx.chat[0].extra = { seen: true };",
				"const ctx2 = SillyTavern.getContext();",
				"const worldInfo = await SillyTavern.loadWorldInfo('主世界书');",
				"let btnClicked = 0;",
				"eventOnButton('切换模式', () => { btnClicked += 1; });",
				"replaceScriptButtons(getScriptId(), [{ name: '切换模式', visible: true }, { name: '隐藏项', visible: false }]);",
				"const bar = document.getElementById('st-script-buttons-bar');",
				"const renderedBtn = bar?.querySelector('button');",
				"renderedBtn?.dispatchEvent({ type: 'click' });",
				"window.__heavyCompatCheck = {",
				"  indirect,",
				"  ctxFrozen: Object.isFrozen(ctx),",
				"  hasMvuEvents: Boolean(window.Mvu?.events?.VARIABLE_UPDATE_ENDED),",
				"  externalMvuSynced: window.Mvu?.externalLoaded === true,",
				"  metaPersisted: ctx2.chatMetadata.phone?.groups?.[0] === 'A',",
				"  extraPersisted: ctx2.chat[0]?.extra?.seen === true,",
				"  worldEntryName: worldInfo.entries['0']?.comment,",
				"  popupConfirm: SillyTavern.POPUP_TYPE.CONFIRM === 2 && ctx.POPUP_TYPE.CONFIRM === 2,",
				"  btnCount: bar?.children.length ?? 0,",
				"  btnClicked,",
				"  hasFormSheld: Boolean(document.getElementById('form_sheld')),",
				"};",
			].join("\n"),
			"heavy-compat-01",
		);
		vm.runInContext(cardScript, context);
		await new Promise((r) => setTimeout(r, 20));

		expect(realParentTouched).toBe(0);
		expect(sandboxWindow.__heavyCompatCheck).toEqual({
			indirect: {
				readBack: true,
				deleted: true,
				rectTop: 42,
				plainParent: "keep",
				mutatedTop: 99,
			},
			ctxFrozen: true,
			hasMvuEvents: true,
			externalMvuSynced: true,
			metaPersisted: true,
			extraPersisted: true,
			worldEntryName: "世界设定",
			popupConfirm: true,
			btnCount: 1,
			btnClicked: 1,
			hasFormSheld: true,
		});
	});

	it("vendor/jquery-shim.js 支持 $(tag, props)、$(window.parent).width()、.toArray()、.appendTo() 与事件命名空间 .off('.ns')", () => {
		const jqueryCode = readStVendorAssets().jqueryJs.toString("utf8");
		interface MiniEl {
			nodeType: number;
			tagName: string;
			id: string;
			className: string;
			innerHTML: string;
			textContent: string;
			parentNode: MiniEl | null;
			children: MiniEl[];
			childNodes: MiniEl[];
			attrs: Record<string, string>;
			style: Record<string, unknown> & {
				setProperty: (k: string, v: string) => void;
				removeProperty: (k: string) => void;
				getPropertyValue: (k: string) => string;
			};
			listeners: Record<string, Array<(e: unknown) => void>>;
			setAttribute: (k: string, v: string) => void;
			getAttribute: (k: string) => string | null;
			removeAttribute: (k: string) => void;
			appendChild: (c: MiniEl) => MiniEl;
			removeChild: (c: MiniEl) => MiniEl;
			querySelectorAll: (sel: string) => MiniEl[];
			addEventListener: (t: string, fn: (e: unknown) => void) => void;
			removeEventListener: (t: string, fn: (e: unknown) => void) => void;
			dispatchEvent: (e: { type: string }) => boolean;
		}
		const makeEl = (tag: string): MiniEl => {
			const cssProps: Record<string, string> = {};
			const style = Object.assign(cssProps, {
				setProperty(k: string, v: string) {
					cssProps[k] = v;
				},
				removeProperty(k: string) {
					delete cssProps[k];
				},
				getPropertyValue(k: string) {
					return cssProps[k] ?? "";
				},
			});
			const el: MiniEl = {
				nodeType: 1,
				tagName: tag.toUpperCase(),
				id: "",
				className: "",
				innerHTML: "",
				textContent: "",
				parentNode: null,
				children: [],
				childNodes: [],
				attrs: {},
				style,
				listeners: {},
				setAttribute(k, v) {
					this.attrs[k] = v;
					if (k === "id") this.id = v;
					if (k === "class") this.className = v;
				},
				getAttribute(k) {
					return Object.prototype.hasOwnProperty.call(this.attrs, k)
						? (this.attrs[k] ?? null)
						: null;
				},
				removeAttribute(k) {
					delete this.attrs[k];
				},
				appendChild(c) {
					c.parentNode = this;
					this.children.push(c);
					this.childNodes.push(c);
					return c;
				},
				removeChild(c) {
					const idx = this.children.indexOf(c);
					if (idx >= 0) this.children.splice(idx, 1);
					const cidx = this.childNodes.indexOf(c);
					if (cidx >= 0) this.childNodes.splice(cidx, 1);
					c.parentNode = null;
					return c;
				},
				querySelectorAll(sel) {
					const out: MiniEl[] = [];
					const walk = (n: MiniEl) => {
						for (const child of n.children) {
							if (sel.startsWith("#") && child.id === sel.slice(1)) {
								out.push(child);
							} else if (sel.toLowerCase() === child.tagName.toLowerCase()) {
								out.push(child);
							}
							walk(child);
						}
					};
					walk(this);
					return out;
				},
				addEventListener(t, fn) {
					if (!this.listeners[t]) this.listeners[t] = [];
					this.listeners[t]?.push(fn);
				},
				removeEventListener(t, fn) {
					this.listeners[t] = (this.listeners[t] ?? []).filter((x) => x !== fn);
				},
				dispatchEvent(e) {
					for (const fn of [...(this.listeners[e.type] ?? [])]) fn(e);
					return true;
				},
			};
			return el;
		};
		const body = makeEl("body");
		const doc = {
			body,
			documentElement: { scrollWidth: 800, scrollHeight: 600 },
			createElement(tag: string) {
				if (tag.toLowerCase() === "template") {
					const holder = makeEl("div");
					return {
						content: holder,
						set innerHTML(html: string) {
							const m = /^<([a-zA-Z0-9-]+)/.exec(html.trim());
							holder.children = [];
							holder.childNodes = [];
							if (m?.[1]) holder.appendChild(makeEl(m[1]));
						},
					};
				}
				return makeEl(tag);
			},
			createTextNode(text: string) {
				const n = makeEl("#text");
				n.nodeType = 3;
				n.textContent = text;
				return n;
			},
			querySelectorAll: (sel: string) =>
				sel === "body" ? [body] : body.querySelectorAll(sel),
			addEventListener() {},
			removeEventListener() {},
		};
		const realParent = {};
		const win: Record<string, unknown> = {
			document: doc,
			innerWidth: 1024,
			innerHeight: 768,
			parent: realParent,
			top: realParent,
			__stParentShim: { isVirtualParent: true },
			Event: class {
				type: string;
				constructor(t: string) {
					this.type = t;
				}
			},
		};
		win.window = win;
		const ctx = vm.createContext(win);
		vm.runInContext(jqueryCode, ctx);

		const result = vm.runInContext(
			`(() => {
				const $btn = $("<div>", {
					id: "mobile-trigger-btn",
					class: "fab",
					html: "<span>开</span>",
					css: { "--accent": "teal", display: "flex" }
				});
				$btn.appendTo("body");
				let hits = 0;
				$("#mobile-trigger-btn").on("click.phoneDoc", () => { hits += 1; });
				$("#mobile-trigger-btn").trigger("click");
				$("#mobile-trigger-btn").off(".phoneDoc");
				$("#mobile-trigger-btn").trigger("click");
				let fadeComplete = 0;
				let animComplete = 0;
				$("#mobile-trigger-btn").fadeOut({
					duration: 300,
					easing: "swing",
					complete() { fadeComplete += 1; },
				});
				$("#mobile-trigger-btn").animate({ opacity: "0.5" }, 200, "swing", () => {
					animComplete += 1;
				});
				return {
					foundId: $("#mobile-trigger-btn")[0]?.id,
					foundHtml: $("#mobile-trigger-btn").html(),
					accentVar: $("#mobile-trigger-btn")[0]?.style["--accent"],
					toArrayLen: $("body").find("div").toArray().length,
					parentWidth: $(window.parent).width(),
					hits,
					fadeComplete,
					animComplete,
				};
			})()`,
			ctx,
		);
		expect(result).toEqual({
			foundId: "mobile-trigger-btn",
			foundHtml: "<span>开</span>",
			accentVar: "teal",
			toArrayLen: 1,
			parentWidth: 1024,
			hits: 1,
			fadeComplete: 1,
			animComplete: 1,
		});
	});
});
