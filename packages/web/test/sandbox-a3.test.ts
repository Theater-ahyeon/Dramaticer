import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildFloorFrameKey } from "../src/components/chat/FloorFrame";
import {
	buildFloorSandboxDocument,
	parseFloorSandboxMessage,
} from "../src/sandbox/floor-sandbox";
import {
	appendSandboxDiagnostic,
	diagnoseSandboxCapabilityDenied,
	diagnoseSandboxRuntimeError,
	diagnoseSandboxViolation,
	extractActiveStoryIdFromPathname,
	readStoredSandboxPanelMode,
	writeStoredSandboxPanelMode,
} from "../src/sandbox/sandbox-diagnostics";

function extractBootstrapScript(doc: string): string {
	const match = /<script>\s*([\s\S]*?)<\/script>/.exec(doc);
	if (!match?.[1]) throw new Error("未找到沙箱启动脚本");
	return match[1];
}

function runSandboxVm(
	storageSnapshot: {
		readonly local: Readonly<Record<string, string>>;
		readonly session: Readonly<Record<string, string>>;
	} = { local: {}, session: {} },
) {
	const doc = buildFloorSandboxDocument({
		html: '<div id="st-host-root"></div>',
		script: null,
		style: null,
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		theme: { dataTheme: "light", variables: {} },
		permissions: ["storage"],
		storageSnapshot,
	});
	const posted: Array<Record<string, unknown>> = [];
	const localBacked = { ...storageSnapshot.local };
	const windowObj: Record<string, unknown> = {
		fetch: () => Promise.resolve({}),
		WebSocket: function FakeWs() {},
		addEventListener() {},
		removeEventListener() {},
	};
	const floorRoot = {
		innerHTML: "",
		querySelectorAll: () => [],
		children: [],
		textContent: "",
		scrollHeight: 10,
	};
	const docObj = {
		documentElement: {
			style: { setProperty() {} },
			setAttribute() {},
			removeAttribute() {},
			scrollHeight: 10,
		},
		head: { appendChild() {} },
		body: { appendChild() {}, children: [], scrollHeight: 10 },
		addEventListener() {},
		getElementById(id: string) {
			if (id === "floor-root") return floorRoot;
			return null;
		},
		createElement() {
			return { attributes: [], style: {}, addEventListener() {} };
		},
	};
	const context = vm.createContext({
		window: windowObj,
		document: docObj,
		parent: {
			postMessage(msg: Record<string, unknown>) {
				posted.push(msg);
				if (msg.type === "floor:storage" && msg.scope === "local") {
					if (msg.op === "set" && typeof msg.key === "string") {
						localBacked[msg.key] = String(msg.value ?? "");
					} else if (msg.op === "remove" && typeof msg.key === "string") {
						delete localBacked[msg.key];
					}
				}
			},
		},
		XMLHttpRequest: { prototype: { open() {} } },
		URL,
		Map,
		Set,
		Proxy,
		Promise,
		JSON,
		Object,
		Array,
		Error,
		String,
		Number,
		Boolean,
		RegExp,
		Math,
		Date,
		encodeURIComponent,
		decodeURIComponent,
		Event: class FakeEvent {
			readonly type: string;
			constructor(type: string) {
				this.type = type;
			}
		},
		console: { error: () => {}, log: () => {}, warn: () => {} },
	});
	vm.runInContext(extractBootstrapScript(doc), context);
	return { windowObj, posted, localBacked };
}

function idbReq<T>(req: {
	onsuccess: ((event: { target: { result: T } }) => void) | null;
	onerror: ((event: { target: { error: Error } }) => void) | null;
}): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = (event) => resolve(event.target.result);
		req.onerror = (event) => reject(event.target.error);
	});
}

describe("A3 沙箱 indexedDB 代理、allowDynamicEval CSP、诊断与路由清理", () => {
	it("无 allow-same-origin 沙箱内 indexedDB 完整读写、索引、游标并经 sandbox_storage 持久化回填", async () => {
		const vm1 = runSandboxVm();
		const idb1 = vm1.windowObj.indexedDB as {
			open: (name: string, version?: number) => Record<string, unknown>;
			databases: () => Promise<Array<{ name: string; version: number }>>;
			deleteDatabase: (name: string) => Record<string, unknown>;
		};
		const localStorage1 = vm1.windowObj.localStorage as Storage;
		expect(idb1).toBeDefined();

		// 1) 打开并升级建表与索引
		const db1 = await new Promise<Record<string, unknown>>(
			(resolve, reject) => {
				const req = idb1.open("card-state", 1) as {
					onupgradeneeded:
						| ((e: { target: { result: unknown } }) => void)
						| null;
					onsuccess: ((e: { target: { result: unknown } }) => void) | null;
					onerror: ((e: { target: { error: Error } }) => void) | null;
				};
				req.onupgradeneeded = (e) => {
					const db = e.target.result as {
						createObjectStore: (
							name: string,
							opts: Record<string, unknown>,
						) => {
							createIndex: (name: string, keyPath: string) => void;
						};
					};
					const store = db.createObjectStore("items", {
						keyPath: "id",
						autoIncrement: true,
					});
					store.createIndex("byKind", "kind");
				};
				req.onsuccess = (e) =>
					resolve(e.target.result as Record<string, unknown>);
				req.onerror = (e) => reject(e.target.error);
			},
		);

		const names = db1.objectStoreNames as {
			contains: (name: string) => boolean;
			length: number;
		};
		expect(names.contains("items")).toBe(true);

		// 2) put / add / get / getAll / index / count / openCursor
		const tx1 = (
			db1.transaction as (
				s: string,
				m: string,
			) => {
				objectStore: (name: string) => Record<string, unknown>;
			}
		)("items", "readwrite");
		const store1 = tx1.objectStore("items") as {
			put: (val: unknown) => Record<string, unknown>;
			add: (val: unknown) => Record<string, unknown>;
			get: (k: unknown) => Record<string, unknown>;
			getAll: () => Record<string, unknown>;
			count: () => Record<string, unknown>;
			index: (name: string) => {
				getAll: (q: unknown) => Record<string, unknown>;
			};
			openCursor: () => Record<string, unknown>;
		};
		const k1 = await idbReq<number>(
			store1.put({ kind: "weapon", label: "长剑" }) as never,
		);
		const k2 = await idbReq<number>(
			store1.add({ id: 10, kind: "potion", label: "药水" }) as never,
		);
		expect(k1).toBe(1);
		expect(k2).toBe(10);

		await expect(
			idbReq(store1.add({ id: 10, kind: "potion", label: "重复" }) as never),
		).rejects.toMatchObject({ name: "ConstraintError" });

		expect(await idbReq(store1.get(1) as never)).toEqual({
			id: 1,
			kind: "weapon",
			label: "长剑",
		});
		expect(await idbReq(store1.count() as never)).toBe(2);
		expect(
			await idbReq(store1.index("byKind").getAll("potion") as never),
		).toEqual([{ id: 10, kind: "potion", label: "药水" }]);

		// 游标遍历
		const cursorLabels: string[] = [];
		await new Promise<void>((resolve, reject) => {
			const cReq = store1.openCursor() as {
				onsuccess: ((e: { target: { result: unknown } }) => void) | null;
				onerror: ((e: { target: { error: Error } }) => void) | null;
			};
			cReq.onsuccess = (e) => {
				const cursor = e.target.result as {
					value: { label: string };
					continue: () => void;
				} | null;
				if (!cursor) {
					resolve();
					return;
				}
				cursorLabels.push(cursor.value.label);
				cursor.continue();
			};
			cReq.onerror = (e) => reject(e.target.error);
		});
		expect(cursorLabels).toEqual(["长剑", "药水"]);

		// 3) IDB 内部前缀不污染 localStorage，且 localStorage.clear() 不会误删 IDB
		localStorage1.setItem("plainKey", "v1");
		expect(localStorage1.length).toBe(1);
		expect(Object.keys(localStorage1)).toEqual(["plainKey"]);
		localStorage1.clear();
		expect(localStorage1.length).toBe(0);

		// 4) 模拟刷新重载：用持久化下来的 localBacked 水合新沙箱，读取到全部记录
		const vm2 = runSandboxVm({ local: vm1.localBacked, session: {} });
		const idb2 = vm2.windowObj.indexedDB as typeof idb1;
		expect(await idb2.databases()).toEqual([
			{ name: "card-state", version: 1 },
		]);
		const db2 = await idbReq<Record<string, unknown>>(
			idb2.open("card-state") as never,
		);
		const tx2 = (
			db2.transaction as (
				s: string,
				m: string,
			) => {
				objectStore: (name: string) => {
					getAll: () => Record<string, unknown>;
					delete: (k: unknown) => Record<string, unknown>;
				};
			}
		)("items", "readwrite");
		expect(await idbReq(tx2.objectStore("items").getAll() as never)).toEqual([
			{ id: 1, kind: "weapon", label: "长剑" },
			{ id: 10, kind: "potion", label: "药水" },
		]);

		await idbReq(tx2.objectStore("items").delete(1) as never);
		expect(await idbReq(tx2.objectStore("items").getAll() as never)).toEqual([
			{ id: 10, kind: "potion", label: "药水" },
		]);

		// 5) deleteDatabase 清理元数据与表
		await idbReq(idb2.deleteDatabase("card-state") as never);
		expect(await idb2.databases()).toEqual([]);
	});

	it("buildFloorSandboxDocument 与 buildFloorFrameKey 正确处理 allowDynamicEval", () => {
		const groups = { media: ["img.example.com"], cdn: [], api: [] };
		const docDefault = buildFloorSandboxDocument({
			html: "<div>hi</div>",
			script: null,
			style: null,
			allowedDomainGroups: groups,
			theme: { dataTheme: "light", variables: {} },
			permissions: [],
		});
		expect(docDefault).not.toContain("'unsafe-eval'");

		const docEval = buildFloorSandboxDocument({
			html: "<div>hi</div>",
			script: null,
			style: null,
			allowedDomainGroups: groups,
			allowDynamicEval: true,
			theme: { dataTheme: "light", variables: {} },
			permissions: [],
		});
		expect(docEval).toContain("'unsafe-eval'");
		expect(docEval).toContain("connect-src 'none'");

		expect(buildFloorFrameKey("n1", groups, false)).not.toBe(
			buildFloorFrameKey("n1", groups, true),
		);
	});

	it("parseFloorSandboxMessage 校验 runtime-error 与 ui-mounted 消息格式", () => {
		expect(
			parseFloorSandboxMessage({
				type: "floor:runtime-error",
				scriptName: "主界面",
				message: "EvalError: Refused to evaluate a string",
				code: "eval",
			}),
		).toEqual({
			kind: "runtime-error",
			scriptName: "主界面",
			message: "EvalError: Refused to evaluate a string",
			code: "eval",
		});
		expect(
			parseFloorSandboxMessage({ type: "floor:runtime-error", message: "" }),
		).toBeNull();
		expect(
			parseFloorSandboxMessage({ type: "floor:ui-mounted", mounted: true }),
		).toEqual({ kind: "ui-mounted", mounted: true });
		expect(
			parseFloorSandboxMessage({ type: "floor:ui-mounted", mounted: "yes" }),
		).toBeNull();
	});

	it("诊断分类、面板视图模式按故事记忆与路由离开识别均准确生效", () => {
		const evalDiag = diagnoseSandboxViolation({
			rejection: "network",
			target: "eval",
			reason: "script-src",
		});
		expect(evalDiag?.kind).toBe("csp-eval");

		const cdnDiag = diagnoseSandboxViolation({
			rejection: "network",
			target: "//cdn.example.invalid/lib.js",
			reason: "script-src-elem",
		});
		expect(cdnDiag).toMatchObject({
			kind: "blocked-domain",
			domain: "cdn.example.invalid",
			suggestedGroup: "cdn",
		});

		const apiDiag = diagnoseSandboxViolation({
			rejection: "network",
			target: "https://example.invalid/v1",
			reason: "connect-src",
		});
		expect(apiDiag).toMatchObject({
			kind: "blocked-domain",
			domain: "example.invalid",
			suggestedGroup: "api",
		});

		// 虚拟占位域名 sandbox.local 不产生诊断卡片或外部资源放行提示
		expect(
			diagnoseSandboxViolation({
				rejection: "network",
				target: "//sandbox.local/script.js",
				reason: "script-src",
			}),
		).toBeNull();
		expect(
			diagnoseSandboxViolation({
				rejection: "network",
				target: "sandbox.local",
				reason: "connect-src",
			}),
		).toBeNull();

		expect(diagnoseSandboxCapabilityDenied("writeState")).toMatchObject({
			kind: "missing-capability",
			capability: "writeState",
		});
		expect(diagnoseSandboxCapabilityDenied("readState")).toBeNull();

		const secErr = diagnoseSandboxRuntimeError({
			scriptName: "挂件",
			message: "Blocked a frame",
			code: "security",
		});
		expect(secErr.kind).toBe("security-parent");

		const list = appendSandboxDiagnostic(
			appendSandboxDiagnostic([], evalDiag),
			evalDiag,
		);
		expect(list).toHaveLength(1);

		// 按故事持久化 drawer / modal / fullscreen
		const backing = new Map<string, string>();
		const fakeStorage = {
			getItem: (k: string) => backing.get(k) ?? null,
			setItem: (k: string, v: string) => {
				backing.set(k, v);
			},
		};
		expect(readStoredSandboxPanelMode("story-a", fakeStorage)).toBe("drawer");
		writeStoredSandboxPanelMode("story-a", "fullscreen", fakeStorage);
		expect(readStoredSandboxPanelMode("story-a", fakeStorage)).toBe(
			"fullscreen",
		);
		expect(readStoredSandboxPanelMode("story-b", fakeStorage)).toBe("drawer");

		// 路由离开识别：非故事路由一律返回 null
		expect(extractActiveStoryIdFromPathname("/stories/s1/play")).toBe("s1");
		expect(extractActiveStoryIdFromPathname("/stories/s1/lore")).toBe("s1");
		expect(extractActiveStoryIdFromPathname("/")).toBeNull();
		expect(extractActiveStoryIdFromPathname("/settings")).toBeNull();
		expect(extractActiveStoryIdFromPathname("/canon")).toBeNull();
		expect(extractActiveStoryIdFromPathname("/worldsmith")).toBeNull();
	});
});
