import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildFloorFrameKey } from "../src/components/chat/FloorFrame";
import { partitionPublicAssetSuggestions } from "../src/sandbox/CardFrontendBanner";
import { buildFloorSandboxDocument } from "../src/sandbox/floor-sandbox";

describe("A1 前端沙箱：离线 Vue 注入、高度握手与公共外链安全分组", () => {
	it("partitionPublicAssetSuggestions 只归集未放行的 media/cdn，并单独隔离 api 联网域名", () => {
		const part = partitionPublicAssetSuggestions(
			[
				{ domain: "example.com", suggestedGroup: "media" },
				{ domain: "example.org", suggestedGroup: "media" },
				{ domain: "cdn.example.invalid", suggestedGroup: "cdn" },
				{ domain: "api.example.invalid", suggestedGroup: "api" },
				{ domain: "sandbox.local", suggestedGroup: "cdn" },
				{ domain: "sub.sandbox.local", suggestedGroup: "api" },
			],
			{
				media: ["example.org"],
				cdn: [],
				api: [],
			},
		);
		expect(part.pendingMedia).toEqual(["example.com"]);
		expect(part.pendingCdn).toEqual(["cdn.example.invalid"]);
		expect(part.skippedApi).toEqual(["api.example.invalid"]);
		expect(part.pendingPublicCount).toBe(2);
	});

	it("buildFloorSandboxDocument 注入离线 vueJs vendor、跳过非 JS script 并隔离 replaceChild 异常", () => {
		const html = buildFloorSandboxDocument({
			html: '<div id="app">hi</div><script type="text/x-template"><div>tpl</div></script><script>window.__ok = 1;</script>',
			script: null,
			style: null,
			theme: { dataTheme: "light", variables: {} },
			permissions: ["readState"],
			localAssetOrigin: "http://127.0.0.1:4173",
			bootNonce: "0123456789abcdef0123456789abcdef",
			vendorAssets: {
				jqueryJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/jq.js",
				lodashJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/lo.js",
				toastrJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/to.js",
				toastrCss: "/sandbox-assets/0123456789abcdef0123456789abcdef/to.css",
				vueJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/vue.js",
				zodJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/zod.js",
				yamlJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/yaml.js",
			},
		});
		expect(html).toContain(
			"http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/vue.js",
		);
		expect(html).toContain(
			"http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/zod.js",
		);
		expect(html).toContain(
			"http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/yaml.js",
		);
		expect(html).toContain("floor:measure");
		expect(html).toContain("scheduleHeights");
		expect(html).toContain("isExecutableScriptType");
		expect(html).toContain("reportInlineScriptError");
		expect(html).toContain("font-src data:");
	});

	it("StorySandboxHost.css 为诊断区与卡片声明 flex-shrink: 0 避免多卡被 iframe 挤压截断", () => {
		const css = readFileSync(
			resolve(import.meta.dirname, "../src/sandbox/StorySandboxHost.css"),
			"utf8",
		);
		expect(css).toMatch(/\.story-sandbox-diag\s*\{[^}]*flex-shrink:\s*0/s);
		expect(css).toMatch(/\.story-sandbox-diag-card\s*\{[^}]*flex-shrink:\s*0/s);
	});

	it("runInlineAndReady 跳过非 JS template/json 脚本且单条 replaceChild 异常不中断后续脚本与 floor:ready", () => {
		const html = buildFloorSandboxDocument({
			html: '<div id="x">ok</div>',
			script: null,
			style: null,
			theme: { dataTheme: "light", variables: {} },
			permissions: ["readState"],
			inlineScripts: [
				{
					id: "after-1",
					name: "后续脚本",
					content: "window.__afterRan = true;",
					isModule: false,
				},
			],
		});
		const scriptMatch = /<script>([\s\S]*?)<\/script>\s*<\/body>/i.exec(html);
		expect(scriptMatch).not.toBeNull();
		const bootScript = scriptMatch?.[1] ?? "";

		const posted: Array<Record<string, unknown>> = [];
		const replacedIds: string[] = [];
		const appendedInlineContents: string[] = [];
		let readyCallbackFired = false;

		interface MockScriptNode {
			id: string;
			tagName: string;
			src: string;
			textContent: string;
			attributes: Array<{ name: string; value: string }>;
			parentNode: {
				replaceChild(nextNode: MockScriptNode, oldNode: MockScriptNode): void;
			} | null;
			getAttribute(name: string): string | null;
			setAttribute(name: string, value: string): void;
		}
		const makeScriptNode = (
			id: string,
			typeAttr: string | null,
			text: string,
		): MockScriptNode => {
			const attrs: Array<{ name: string; value: string }> = [
				{ name: "id", value: id },
			];
			if (typeAttr !== null) attrs.push({ name: "type", value: typeAttr });
			return {
				id,
				tagName: "SCRIPT",
				src: "",
				textContent: text,
				attributes: attrs,
				parentNode: null,
				getAttribute(name) {
					return attrs.find((a) => a.name === name)?.value ?? null;
				},
				setAttribute(name, value) {
					attrs.push({ name, value });
					if (name === "id") this.id = value;
				},
			};
		};

		const tplScript = makeScriptNode(
			"tpl",
			"text/x-template",
			"<div>tpl</div>",
		);
		const jsonScript = makeScriptNode("cfg", "application/json", '{"a":1}');
		const badJsScript = makeScriptNode(
			"bad-js",
			"text/javascript",
			"const = ;",
		);
		const goodJsScript = makeScriptNode("good-js", null, "window.__good = 1;");

		const fakeParent = {
			replaceChild(_nextNode: MockScriptNode, oldNode: MockScriptNode) {
				replacedIds.push(oldNode.id);
				if (oldNode.id === "bad-js") {
					throw new SyntaxError(
						"Failed to execute 'replaceChild' on 'Node': Invalid or unexpected token",
					);
				}
			},
		};
		for (const s of [tplScript, jsonScript, badJsScript, goodJsScript]) {
			s.parentNode = fakeParent;
		}

		const floorRoot = {
			id: "floor-root",
			innerHTML: "",
			children: [],
			querySelectorAll(sel: string) {
				return sel === "script"
					? [tplScript, jsonScript, badJsScript, goodJsScript]
					: [];
			},
		};
		const docEl = {
			dataset: {} as Record<string, string>,
			style: { setProperty() {} },
			scrollHeight: 120,
			setAttribute() {},
			removeAttribute() {},
		};
		const bodyEl = {
			children: [floorRoot],
			scrollHeight: 120,
			appendChild(el: { textContent?: string }) {
				if (typeof el.textContent === "string") {
					appendedInlineContents.push(el.textContent);
				}
				return el;
			},
		};
		const fakeDoc = {
			readyState: "complete",
			documentElement: docEl,
			head: { appendChild() {} },
			body: bodyEl,
			getElementById(id: string) {
				return id === "floor-root" ? floorRoot : null;
			},
			createElement(tag: string) {
				return {
					tagName: tag.toUpperCase(),
					attributes: [] as Array<{ name: string; value: string }>,
					src: "",
					type: "",
					async: true,
					crossOrigin: "",
					textContent: "",
					setAttribute(name: string, value: string) {
						this.attributes.push({ name, value });
					},
					addEventListener() {},
				};
			},
			addEventListener(_type: string, _fn: () => void) {},
		};
		class FakeXhr {
			open() {}
		}
		const fakeWin: Record<string, unknown> = {
			fetch: () => Promise.resolve({}),
			XMLHttpRequest: FakeXhr,
			WebSocket: function FakeWs() {},
			addEventListener() {},
			removeEventListener() {},
			postMessage() {},
			document: fakeDoc,
		};
		const fakeParentWin = {
			postMessage(msg: unknown) {
				posted.push(msg as Record<string, unknown>);
			},
		};
		const ctx = vm.createContext({
			window: fakeWin,
			self: fakeWin,
			document: fakeDoc,
			parent: fakeParentWin,
			console: { error: () => {}, log: () => {}, warn: () => {} },
			Event: class FakeEvent {
				type: string;
				constructor(type: string) {
					this.type = type;
				}
			},
			XMLHttpRequest: FakeXhr,
			WebSocket: fakeWin.WebSocket,
			Promise,
			Map,
			Set,
			Object,
			Array,
			Error,
			SyntaxError,
			String,
			Number,
			Boolean,
			JSON,
			Math,
			setTimeout: undefined,
		});
		// 预先挂一个 DOMContentLoaded 回调（在 boot 脚本接管后注册不冲突）
		vm.runInContext(bootScript, ctx);
		fakeDoc.addEventListener("DOMContentLoaded", () => {
			readyCallbackFired = true;
		});

		expect(replacedIds).toEqual(["bad-js", "good-js"]);
		expect(appendedInlineContents).toContain("window.__afterRan = true;");
		expect(
			posted.some(
				(m) =>
					m.type === "floor:runtime-error" &&
					m.scriptName === "bad-js" &&
					String(m.message).includes("Invalid or unexpected token"),
			),
		).toBe(true);
		expect(posted.some((m) => m.type === "floor:ready")).toBe(true);
		// DOMContentLoaded 延后注册在 complete 态也会异步触发
		return new Promise<void>((resolveDone) => {
			setImmediate(() => {
				expect(readyCallbackFired).toBe(true);
				resolveDone();
			});
		});
	});

	it("buildFloorFrameKey 随放行域名变化而更新，驱动 iframe 与监听重新绑定", () => {
		const before = buildFloorFrameKey("n1", { media: [], cdn: [], api: [] });
		const after = buildFloorFrameKey("n1", {
			media: ["example.com"],
			cdn: ["fonts.googleapis.com"],
			api: [],
		});
		expect(after).not.toBe(before);
	});
});
