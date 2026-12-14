import vm from "node:vm";
import { StoryStore } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import { renderCharacterPrompt } from "../src/chat/character.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import {
	ST_CARD_UI_KEY,
	type StCardUiConfig,
} from "../src/st-renderer/config.js";
import { discoverStHelperScripts } from "../src/st-renderer/helper-scripts.js";
import { findJsScriptClose } from "../src/st-renderer/parent-rewrite.js";
import { createStCardFloorRenderer } from "../src/st-renderer/renderer.js";
import {
	buildStCardUiScript,
	isEsModuleScript,
} from "../src/st-renderer/shim.js";
import { readStVendorAssets } from "../src/st-renderer/vendor.js";

describe("重型酒馆卡兼容层加固（注释宏、楼层脚本去重、MVU 补丁清洗、虚拟父域 eval）", () => {
	it("renderCharacterPrompt 剥离 {{//...}} 注释宏并跳过清空后的分段", () => {
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "示例角色",
					description: "安静的图书馆管理员。{{//internal:encrypted_blob_xyz}}",
					personality: "",
					scenario: "{{//39f82d66:eyJjaXBoZXJ0ZXh0IjoiYWJjIn0=}}",
				},
			}),
		);
		const prompt = renderCharacterPrompt(card);
		expect(prompt).toContain("你扮演的角色：示例角色");
		expect(prompt).toContain("安静的图书馆管理员。");
		expect(prompt).not.toContain("encrypted_blob_xyz");
		expect(prompt).not.toContain("39f82d66");
		expect(prompt).not.toContain("场景：");
	});

	it("重型故事级脚本套件不在纯文本楼层重复加载，仅在命中正则时轻量渲染且剥离裸 MVU JSON Patch 围栏", async () => {
		const heavyConfig: StCardUiConfig = {
			version: 1,
			characterName: "重型测试卡",
			regexEnabled: true,
			helperEnabled: true,
			regexes: [
				{
					id: "evt",
					name: "美化事件",
					findRegex: "/<WorldEvent>([\\s\\S]*?)<\\/WorldEvent>/g",
					replaceString: '<div class="evt">$1</div>',
					trimStrings: [],
					substituteRegex: null,
				},
			],
			scripts: [
				{ id: "s0", name: "loader", content: "window.__boot = 1;" },
				{ id: "s1", name: "panel", content: "window.__panel = 1;" },
				{ id: "s2", name: "phone", content: "window.__phone = 1;" },
			],
		};
		const renderer = createStCardFloorRenderer(heavyConfig);
		expect(renderer).not.toBeNull();
		if (renderer === null) return;

		// 未命中任何显示正则的纯正文楼层退回原生 React 排版
		const plainFloor = await renderer.render({
			nodeId: "n-plain",
			raw: "窗外阳光很好，两人交换了一个眼神。",
			blocks: [],
			state: {},
		});
		expect(plainFloor).toBeNull();

		// 正则仅产出隐藏空占位槽位（hidden / display:none）时同样退回原生 React 排版，避免 N 层楼重复挂载重型 iframe
		const hiddenSlotRenderer = createStCardFloorRenderer({
			...heavyConfig,
			regexes: [
				{
					id: "cg-slot",
					name: "隐藏槽位",
					findRegex: "/<IMG>[\\s\\S]*?<\\/IMG>/g",
					replaceString:
						'<span class="cg-slot" data-slot="" style="display:none;" hidden></span>',
					trimStrings: [],
					substituteRegex: null,
				},
			],
		});
		expect(
			await hiddenSlotRenderer?.render({
				nodeId: "n-hidden-slot",
				raw: "柴油机的声音渐近。<IMG>cg_truck</IMG>\n两人躲在油桶后。",
				blocks: [],
				state: {},
			}),
		).toBeNull();

		// 命中显示正则的楼层轻量渲染：不重复塞入 3 个故事级脚本，且清掉裸 MVU Patch 围栏、保留普通代码块
		const matchedFloor = await renderer.render({
			nodeId: "n-evt",
			raw: [
				"<WorldEvent>校园广播响起</WorldEvent>",
				"```json",
				'[{"op":"replace","path":"/时间/分钟","value":45}]',
				"```",
				"```json",
				'{"note":"普通数据展示"}',
				"```",
			].join("\n"),
			blocks: [],
			state: {},
		});
		expect(matchedFloor).not.toBeNull();
		expect(matchedFloor?.html).toContain('class="evt"');
		expect(matchedFloor?.html).not.toContain("/时间/分钟");
		expect(matchedFloor?.html).toContain("普通数据展示");
		expect(matchedFloor?.script).not.toContain("window.__panel = 1");
	});

	it("window.eval 绑定虚拟父域，动态 eval 下载的脚本读 window.parent.document 不再触发跨域 SecurityError", () => {
		const script = buildStCardUiScript({
			nodeId: "n-eval",
			characterName: "云端卡",
			raw: "",
			mvu: {},
			scripts: [],
			events: {},
		});
		const crossOriginParent = new Proxy(
			{},
			{
				get() {
					const err = new Error("Blocked a frame with origin null");
					err.name = "SecurityError";
					throw err;
				},
			},
		);
		const fakeDoc = {
			nodeType: 9,
			getElementById: () => null,
			querySelector: () => null,
		};
		const sandboxWin: Record<string, unknown> = {
			document: fakeDoc,
			parent: crossOriginParent,
			top: crossOriginParent,
			location: { href: "about:srcdoc", origin: "null" },
			navigator: { userAgent: "test" },
			console,
			postMessage: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => true,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			Promise,
			Object,
			Array,
			Function,
			Proxy,
			Reflect,
			WeakMap,
			WeakSet,
			Map,
			Set,
			JSON,
			Error,
			TypeError,
			RegExp,
			String,
			Number,
			Boolean,
			Math,
			Date,
			eval,
		};
		sandboxWin.window = sandboxWin;
		sandboxWin.self = sandboxWin;
		sandboxWin.globalThis = sandboxWin;

		const ctx = vm.createContext(sandboxWin);
		vm.runInContext(script, ctx);

		// 模拟云端加载器执行 (0, window.eval)(bundle)，其中 bundle 裸读 window.parent.document / window.top.document
		const result = vm.runInContext(
			`(0, window.eval)('(function(){"use strict"; var _pw = window.parent || window; var _pd = _pw.document; var _td = window.top.document; return _pd === _td && _pd.nodeType === 9; })()')`,
			ctx,
		);
		expect(result).toBe(true);
	});

	it("createHostPayload 对超大世界书（>128 KB）不内联进 bootstrapScript，改由 readLore 按需读取", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-host", title: "大世界书" });
			const config: StCardUiConfig = {
				version: 1,
				characterName: "大卡",
				regexEnabled: false,
				helperEnabled: true,
				regexes: [],
				scripts: [{ id: "s0", name: "app", content: "window.__ok = true;" }],
			};
			store.setStoryValue("s-host", ST_CARD_UI_KEY, config as never);
			const ext = createStCompatHostExtensions();
			const provider = ext.floorRenderers.providers[0];
			const hugeLore = Array.from({ length: 20 }, (_, i) => ({
				id: `l-${i}`,
				name: `条目-${i}`,
				content: "世界设定正文".repeat(2_000),
				constant: false,
				keywords: [],
			}));
			const payload = provider?.createHostPayload?.(store, "s-host", {
				storyId: "s-host",
				headNodeId: null,
				state: { mvu: {} },
				nativeProjection: {},
				floorsWindow: [],
				loreEntries: hugeLore,
			});
			expect(payload).not.toBeNull();
			expect(payload?.bootstrapScript.length ?? 0).toBeLessThan(120_000);
			expect(payload?.bootstrapScript).not.toContain("条目-19");
		} finally {
			store.close();
		}
	});

	it("discoverStHelperScripts 兼容 TavernHelper v3 嵌套元组数组格式 [['scripts', [...]], ['variables', {...}]]", () => {
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "元组格式卡",
					description: "测试",
					extensions: {
						tavern_helper: [
							[
								"scripts",
								[
									{
										type: "script",
										id: "panel-1",
										name: "主面板",
										content: "console.log('hi');",
										enabled: true,
									},
								],
							],
							["variables", { hp: 100 }],
						],
					},
				},
			}),
		);
		const scripts = discoverStHelperScripts(card);
		expect(scripts).toHaveLength(1);
		expect(scripts[0]?.name).toBe("主面板");
	});

	it("垫片如实暴露运行期能力声明，且 #send_but click 与实时 state:changed/floor:added 正确联动", async () => {
		const script = buildStCardUiScript({
			nodeId: "n-live",
			characterName: "实时卡",
			raw: "",
			mvu: { 精力: 80 },
			scripts: [],
			events: {
				MESSAGE_SENT: "message_sent",
				MESSAGE_RECEIVED: "message_received",
				GENERATION_STOPPED: "generation_stopped",
				GENERATION_ENDED: "generation_ended",
			},
			ejsActive: true,
			mvuActive: true,
			worldbookName: "实时世界书",
			cardScriptsMeta: [
				{ id: "s1", name: "面板", enabled: true, type: "script" },
			],
		});
		const posted: Array<Record<string, unknown>> = [];
		const listeners = new Map<string, Array<(e: unknown) => void>>();
		const makeEl = (tag: string, id = "") => {
			const elListeners = new Map<string, Array<(e: unknown) => void>>();
			const dispatchEvent = (evt: {
				type: string;
				preventDefault?: () => void;
			}) => {
				for (const fn of elListeners.get(evt.type) ?? []) fn(evt);
				return true;
			};
			const el: Record<string, unknown> = {
				tagName: tag.toUpperCase(),
				id,
				value: "",
				className: "",
				style: {},
				children: [] as unknown[],
				attributes: {} as Record<string, string>,
				setAttribute(k: string, v: string) {
					(this.attributes as Record<string, string>)[k] = v;
				},
				getAttribute(k: string) {
					return (this.attributes as Record<string, string>)[k] ?? null;
				},
				appendChild(child: unknown) {
					(this.children as unknown[]).push(child);
					return child;
				},
				querySelector() {
					return null;
				},
				querySelectorAll() {
					return [];
				},
				remove() {},
				addEventListener(type: string, fn: (e: unknown) => void) {
					const list = elListeners.get(type) ?? [];
					list.push(fn);
					elListeners.set(type, list);
				},
				dispatchEvent,
				click() {
					dispatchEvent({ type: "click", preventDefault() {} });
				},
			};
			return el;
		};
		const byId = new Map<string, Record<string, unknown>>();
		const body = makeEl("body");
		const fakeDoc: Record<string, unknown> = {
			nodeType: 9,
			body,
			documentElement: makeEl("html"),
			createElement(tag: string) {
				const el = makeEl(tag);
				return new Proxy(el, {
					set(target, prop, value) {
						target[String(prop)] = value;
						if (prop === "id" && typeof value === "string" && value) {
							byId.set(value, target);
						}
						return true;
					},
				});
			},
			getElementById(id: string) {
				return byId.get(id) ?? null;
			},
			querySelector() {
				return null;
			},
		};
		const sandboxWin: Record<string, unknown> = {
			document: fakeDoc,
			location: { href: "about:srcdoc", origin: "null" },
			navigator: { userAgent: "test" },
			console,
			dramaticerBridge: {
				sendMessage(text: string) {
					posted.push({
						type: "floor:bridge",
						method: "sendMessage",
						args: [text],
					});
					return Promise.resolve(null);
				},
			},
			parent: {
				postMessage(msg: unknown) {
					posted.push(msg as Record<string, unknown>);
				},
			},
			postMessage() {},
			addEventListener(type: string, fn: (e: unknown) => void) {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			},
			removeEventListener() {},
			dispatchEvent() {
				return true;
			},
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			Promise,
			Object,
			Array,
			Function,
			Proxy,
			Reflect,
			WeakMap,
			WeakSet,
			Map,
			Set,
			JSON,
			Error,
			TypeError,
			RegExp,
			String,
			Number,
			Boolean,
			Math,
			Date,
			eval,
		};
		sandboxWin.window = sandboxWin;
		sandboxWin.self = sandboxWin;
		sandboxWin.globalThis = sandboxWin;
		const ctx = vm.createContext(sandboxWin);
		vm.runInContext(script, ctx);

		// 1. 能力自检如实反映已启用插件与角色卡扩展元数据
		const diag = vm.runInContext(
			`({
				ejs: window.extension_settings.EjsTemplate?.enabled === true,
				mvu: typeof window.extension_settings.mvu_settings === "object",
				world: SillyTavern.getContext().characters[0].data.extensions.world,
				scriptsCount: SillyTavern.getContext().characters[0].data.extensions.tavern_helper.scripts.length
			})`,
			ctx,
		) as Record<string, unknown>;
		expect(diag).toEqual({
			ejs: true,
			mvu: true,
			world: "实时世界书",
			scriptsCount: 1,
		});

		// 2. 点击虚拟 #send_but 按钮触发 sendMessage 桥调用
		const sendTextarea = byId.get("send_textarea");
		const sendBut = byId.get("send_but");
		expect(sendTextarea).toBeDefined();
		expect(sendBut).toBeDefined();
		if (sendTextarea && sendBut) {
			sendTextarea.value = "开始新篇章";
			(sendBut.click as () => void)();
		}
		expect(
			posted.some(
				(m) =>
					m.type === "floor:bridge" &&
					m.method === "sendMessage" &&
					Array.isArray(m.args) &&
					m.args[0] === "开始新篇章",
			),
		).toBe(true);

		// 3. 实时同步 state:changed + floor:added 触发 MVU 与酒馆事件
		const fired = vm.runInContext(
			`(function() {
				var log = [];
				eventOn("mag_variable_update_ended", function(v) { log.push("mvu:" + v.stat_data["精力"]); });
				eventOn("message_received", function() { log.push("recv"); });
				eventOn("generation_stopped", function() { log.push("stop"); });
				return log;
			})()`,
			ctx,
		) as string[];
		const msgHandlers = listeners.get("message") ?? [];
		for (const fn of msgHandlers) {
			fn({
				source: sandboxWin.parent,
				data: {
					type: "sandbox:event",
					event: "state:changed",
					payload: { mvu: { 精力: 95 } },
				},
			});
			fn({
				source: sandboxWin.parent,
				data: {
					type: "sandbox:event",
					event: "floor:added",
					payload: {
						floorsWindow: [
							{ message_id: 0, role: "assistant", message: "开场" },
							{ message_id: 1, role: "assistant", message: "新回复" },
						],
					},
				},
			});
		}
		expect(fired).toEqual(["mvu:95", "recv", "stop"]);

		// 4. SillyTavern.getContext() O(1) 缓存上下文 + characters.extensions 跨调用持久 + waitGlobalInitialized
		const ctxResult = await vm.runInContext(
			`(async function() {
				var c1 = SillyTavern.getContext();
				var c2 = SillyTavern.getContext();
				c1.characters[0].data.extensions.cached_flag = "ok";
				var p = waitGlobalInitialized("LateGlobal", 1000);
				initializeGlobal("LateGlobal", { ready: 42 });
				var late = await p;
				return {
					sameRef: c1 === c2,
					frozen: Object.isFrozen(c1),
					chatLen: c2.chat.length,
					cachedFlag: c2.characters[0].data.extensions.cached_flag,
					lateReady: late && late.ready
				};
			})()`,
			ctx,
		);
		expect(ctxResult).toEqual({
			sameRef: true,
			frozen: true,
			chatLen: 2,
			cachedFlag: "ok",
			lateReady: 42,
		});
	});

	it("findJsScriptClose 在 //# sourceMappingURL=...</script> 单行注释处正确闭合，不吞并后续 <style>", () => {
		const html =
			"<script>const x=1;\n//# sourceMappingURL=index.js.map</script><style>.card{color:red}</style><script>const y=2;</script>";
		const start = "<script>".length;
		const match = findJsScriptClose(html, start);
		expect(match).not.toBeNull();
		expect(html.slice(start, match?.bodyEnd)).toBe(
			"const x=1;\n//# sourceMappingURL=index.js.map",
		);
		expect(html.slice(match?.closeEnd)).toBe(
			"<style>.card{color:red}</style><script>const y=2;</script>",
		);
	});

	it("isEsModuleScript 识别压缩后的 import{...} / export{...}，不误判动态 import() 与注释", () => {
		expect(
			isEsModuleScript('import{ref as a}from"https://example.com/vue";'),
		).toBe(true);
		expect(
			isEsModuleScript(
				'const x=1;import*as p from"https://example.com/pinia";',
			),
		).toBe(true);
		expect(isEsModuleScript("const a=1;export{a as default};")).toBe(true);
		expect(isEsModuleScript('const mod = import("./lazy.js");')).toBe(false);
		expect(isEsModuleScript('// import foo from "bar"\nconst a = 1;')).toBe(
			false,
		);
	});

	it("垫片支持 errorCatched、SlashCommandParser 自定义斜杠命令、Pinia 4 标志与 NodeFilter 父代理转发", async () => {
		const script = buildStCardUiScript({
			nodeId: "n-ext",
			characterName: "重卡",
			raw: "",
			mvu: {},
			scripts: [],
			events: {},
		});
		const posted: Array<Record<string, unknown>> = [];
		const listeners = new Map<string, Array<(e: unknown) => void>>();
		const sandboxWin: Record<string, unknown> = {
			document: {
				nodeType: 9,
				getElementById: () => null,
				querySelector: () => null,
			},
			NodeFilter: { SHOW_ELEMENT: 1 },
			location: { href: "about:srcdoc", origin: "null" },
			navigator: { userAgent: "test" },
			console,
			parent: {
				postMessage(msg: unknown) {
					posted.push(msg as Record<string, unknown>);
				},
			},
			postMessage() {},
			addEventListener(type: string, fn: (e: unknown) => void) {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			},
			removeEventListener() {},
			dispatchEvent: () => true,
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			Promise,
			Object,
			Array,
			Function,
			Proxy,
			Reflect,
			WeakMap,
			WeakSet,
			Map,
			Set,
			JSON,
			Error,
			TypeError,
			RegExp,
			String,
			Number,
			Boolean,
			Math,
			Date,
			eval,
		};
		sandboxWin.window = sandboxWin;
		sandboxWin.self = sandboxWin;
		sandboxWin.globalThis = sandboxWin;
		const ctx = vm.createContext(sandboxWin);
		vm.runInContext(script, ctx);

		const res = await vm.runInContext(
			`(async function() {
				const stCtx = SillyTavern.getContext();
				stCtx.SlashCommandParser.addCommandObject(
					stCtx.SlashCommand.fromProps({
						name: "dice",
						callback: (_named, arg) => "rolled:" + arg
					})
				);
				const rollOut = await triggerSlash("/dice 2d6");
				const safeFn = errorCatched(() => { throw new Error("boom"); });
				const safeOut = safeFn();
				let btnHit = 0;
				eventOnButton("存档", () => { btnHit += 1; });
				appendInexistentScriptButtons([{ name: "存档", visible: true }]);
				return {
					ver: getTavernHelperVersion(),
					rollOut,
					safeOut,
					nodeFilterVal: window.__stParentShim.NodeFilter.SHOW_ELEMENT,
					piniaFlag: typeof window.__VUE_OPTIONS_API__ === "boolean",
					btnHitBefore: btnHit,
					getBtnHit: () => btnHit
				};
			})()`,
			ctx,
		);
		expect(res.ver).toBe("4.13.0");
		expect(res.rollOut).toBe("rolled:2d6");
		expect(res.safeOut).toBeUndefined();
		expect(res.nodeFilterVal).toBe(1);
		expect(res.piniaFlag).toBe(true);
		expect(
			posted.some(
				(m) =>
					m.type === "floor:script-buttons" &&
					Array.isArray(m.buttons) &&
					m.buttons.length === 1,
			),
		).toBe(true);
		const btnPayload = (
			posted.find((m) => m.type === "floor:script-buttons") as {
				buttons: Array<{ scriptId: string; name: string }>;
			}
		).buttons[0];
		for (const fn of listeners.get("message") ?? []) {
			fn({
				source: sandboxWin.parent,
				data: {
					type: "sandbox:event",
					event: "script-button:click",
					payload: btnPayload,
				},
			});
		}
		expect(res.getBtnHit()).toBe(1);
	});

	it("楼层渲染器展开 {{userAvatarPath}} 宏为内联 data URI 并将 <style> 内 vh 重写为 --TH-viewport-height", async () => {
		const renderer = createStCardFloorRenderer({
			version: 1,
			characterName: "修仙卡",
			regexEnabled: true,
			helperEnabled: false,
			directHtmlEnabled: true,
			regexes: [],
			scripts: [],
		});
		const rendered = await renderer?.render({
			nodeId: "n-av",
			raw: '<style>.hero{min-height:100vh;padding:2.5dvh}</style><img src="{{userAvatarPath}}" class="user_avatar" />',
			blocks: [],
			state: {},
		});
		expect(rendered).not.toBeNull();
		expect(rendered?.html).not.toContain("{{userAvatarPath}}");
		expect(rendered?.html).toContain("data:image/svg+xml");
		expect(rendered?.html).toContain(
			"calc(var(--TH-viewport-height, 8.6px) * 100)",
		);
		expect(rendered?.html).toContain(
			"calc(var(--TH-viewport-height, 8.6px) * 2.5)",
		);
	});

	it("readStVendorAssets 离线内置 Pinia / VueRouter / showdown / marked / Tailwind / faCss 且可在沙箱内协同初始化", () => {
		const assets = readStVendorAssets();
		expect(assets.piniaJs.byteLength).toBeGreaterThan(3_000);
		expect(assets.vueRouterJs.byteLength).toBeGreaterThan(15_000);
		expect(assets.showdownJs.byteLength).toBeGreaterThan(40_000);
		expect(assets.markedJs.byteLength).toBeGreaterThan(30_000);
		expect(assets.tailwindJs.byteLength).toBeGreaterThan(100_000);
		expect(assets.faCss.toString("utf8")).toContain(".fa-check::before");

		const sandboxWin: Record<string, unknown> = {
			__VUE_PROD_DEVTOOLS__: false,
			__VUE_OPTIONS_API__: true,
			__VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
			console,
			setTimeout,
			clearTimeout,
			navigator: { userAgent: "test" },
			location: {
				href: "http://127.0.0.1/",
				pathname: "/",
				search: "",
				hash: "",
			},
			history: { state: null, pushState() {}, replaceState() {} },
			addEventListener() {},
			removeEventListener() {},
		};
		sandboxWin.window = sandboxWin;
		sandboxWin.self = sandboxWin;
		sandboxWin.globalThis = sandboxWin;
		const ctx = vm.createContext(sandboxWin);
		vm.runInContext(assets.vueJs.toString("utf8"), ctx);
		vm.runInContext(assets.piniaJs.toString("utf8"), ctx);
		vm.runInContext(assets.vueRouterJs.toString("utf8"), ctx);
		vm.runInContext(assets.showdownJs.toString("utf8"), ctx);
		vm.runInContext(assets.markedJs.toString("utf8"), ctx);

		const out = vm.runInContext(
			`(function() {
				var pinia = Pinia.createPinia();
				var useCounter = Pinia.defineStore("counter", {
					state: function () { return { n: 1 }; },
					actions: { inc: function () { this.n += 1; } }
				});
				var store = useCounter(pinia);
				store.inc();
				var router = VueRouter.createRouter({
					history: VueRouter.createMemoryHistory(),
					routes: [{ path: "/", component: { template: "<div/>" } }]
				});
				var sdHtml = new showdown.Converter().makeHtml("**粗体**");
				var mkHtml = marked.parse("**标题**");
				return {
					count: store.n,
					hasRouter: typeof router.push === "function",
					sdHtml: sdHtml,
					mkHtml: mkHtml
				};
			})()`,
			ctx,
		) as Record<string, unknown>;
		expect(out.count).toBe(2);
		expect(out.hasRouter).toBe(true);
		expect(String(out.sdHtml)).toContain("<strong>粗体</strong>");
		expect(String(out.mkHtml)).toContain("<strong>标题</strong>");
	});
});
