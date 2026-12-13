import type { ReactNode } from "react";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

/**
 * 权威共享 MiniDOM 测试辅助底座（Single Source of Truth）：
 * - 替代 `packages/web/test/` 中散落拷贝的 `MiniNode`/`MiniDocument` 实现；
 * - 提供严格事件派发器（缺失 handler 时显式抛错，杜绝 `?.()` 静默假绿）；
 * - 提供 `renderMiniDom()` 自动挂载 `onTestFinished` 卸载与全局恢复，避免断言失败时泄漏。
 */

export class MiniNode {
	nodeType: number;
	nodeName: string;
	ownerDocument: MiniDocument;
	parentNode: MiniNode | null = null;
	childNodes: MiniNode[] = [];
	textContentValue = "";

	constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
		this.nodeType = nodeType;
		this.nodeName = nodeName;
		this.ownerDocument = ownerDocument;
	}

	get firstChild(): MiniNode | null {
		return this.childNodes[0] ?? null;
	}

	get lastChild(): MiniNode | null {
		return this.childNodes.at(-1) ?? null;
	}

	get nextSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const i = this.parentNode.childNodes.indexOf(this);
		return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
	}

	get previousSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const i = this.parentNode.childNodes.indexOf(this);
		return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
	}

	get isConnected(): boolean {
		let cur: MiniNode | null = this;
		while (cur !== null) {
			if (
				cur === this.ownerDocument ||
				cur === this.ownerDocument.documentElement
			) {
				return true;
			}
			cur = cur.parentNode;
		}
		return false;
	}

	get textContent(): string {
		if (this.nodeType === 3) return this.textContentValue;
		return this.childNodes.map((c) => c.textContent).join("");
	}

	set textContent(value: string) {
		if (this.nodeType === 3) {
			this.textContentValue = String(value);
		} else {
			this.childNodes = [];
			if (value) {
				this.appendChild(this.ownerDocument.createTextNode(String(value)));
			}
		}
	}

	get nodeValue(): string {
		return this.textContentValue;
	}

	set nodeValue(value: string) {
		this.textContentValue = String(value);
	}

	appendChild(child: MiniNode): MiniNode {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}

	insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
		if (ref === null) return this.appendChild(child);
		if (child.parentNode) child.parentNode.removeChild(child);
		const i = this.childNodes.indexOf(ref);
		child.parentNode = this;
		if (i < 0) this.childNodes.push(child);
		else this.childNodes.splice(i, 0, child);
		return child;
	}

	removeChild(child: MiniNode): MiniNode {
		const i = this.childNodes.indexOf(child);
		if (i >= 0) {
			this.childNodes.splice(i, 1);
			child.parentNode = null;
		}
		return child;
	}

	remove(): void {
		this.parentNode?.removeChild(this);
	}

	contains(other: MiniNode | null): boolean {
		let cur = other;
		while (cur !== null) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}
}

export class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	dataset: Record<string, string> = {};
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		removeProperty: (k: string) => void;
	};
	private _value = "";
	defaultValue = "";
	checked = false;
	private _selected = false;
	defaultSelected = false;
	disabled = false;
	open = false;
	className = "";
	id = "";
	href = "";
	download = "";
	rel = "";
	clicked = false;
	files: readonly unknown[] | null = null;
	private readonly listeners = new Map<
		string,
		Set<(...args: unknown[]) => void>
	>();

	get selected(): boolean {
		return this._selected;
	}

	set selected(v: boolean) {
		const next = Boolean(v);
		if (
			next &&
			this.tagName === "OPTION" &&
			this.parentNode instanceof MiniElement &&
			this.parentNode.tagName === "SELECT"
		) {
			for (const opt of this.parentNode.options) {
				if (opt !== this) opt._selected = false;
			}
		}
		this._selected = next;
	}

	get value(): string {
		if (this.tagName === "SELECT") {
			const hit = this.options.find((o) => o.selected);
			if (hit) return hit.value;
		}
		return this._value;
	}

	set value(v: string) {
		const str = String(v);
		this._value = str;
		if (this.tagName === "SELECT") {
			for (const opt of this.options) {
				opt._selected = opt.value === str;
			}
		}
	}

	constructor(tag: string, ownerDocument: MiniDocument) {
		super(1, tag.toUpperCase(), ownerDocument);
		this.tagName = tag.toUpperCase();
		const s: Record<string, string> = {};
		this.style = Object.assign(s, {
			setProperty: (k: string, v: string) => {
				s[k] = v;
			},
			removeProperty: (k: string) => {
				delete s[k];
			},
		});
	}

	get children(): MiniElement[] {
		return this.childNodes.filter(
			(node): node is MiniElement => node instanceof MiniElement,
		);
	}

	get options(): readonly MiniElement[] {
		return this.childNodes.filter(
			(child): child is MiniElement =>
				child instanceof MiniElement && child.tagName === "OPTION",
		);
	}

	setAttribute(name: string, value: string): void {
		const s = String(value);
		this.attributes.set(name, s);
		if (name === "id") this.id = s;
		if (name === "class") this.className = s;
		if (name === "value") this.value = s;
		if (name === "disabled") this.disabled = true;
		if (name.startsWith("data-")) {
			const key = name
				.slice(5)
				.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
			this.dataset[key] = s;
		}
	}

	getAttribute(name: string): string | null {
		if (name === "class") return this.className || null;
		if (name === "id") return this.id || null;
		return this.attributes.get(name) ?? null;
	}

	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "id") this.id = "";
		if (name === "class") this.className = "";
		if (name === "disabled") this.disabled = false;
	}

	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}

	getAttributeNames(): string[] {
		return [...this.attributes.keys()];
	}

	addEventListener(type: string, fn: (...args: unknown[]) => void): void {
		const bucket = this.listeners.get(type) ?? new Set();
		bucket.add(fn);
		this.listeners.set(type, bucket);
	}

	removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
		this.listeners.get(type)?.delete(fn);
	}

	dispatchEvent(event: { type?: string } & Record<string, unknown>): boolean {
		const type = typeof event.type === "string" ? event.type : "";
		for (const fn of this.listeners.get(type) ?? []) {
			fn(event);
		}
		return true;
	}

	focus(): void {
		this.ownerDocument.activeElement = this;
	}

	blur(): void {
		if (this.ownerDocument.activeElement === this) {
			this.ownerDocument.activeElement = null;
		}
	}

	click(): void {
		this.clicked = true;
		this.ownerDocument.lastClickedAnchor = this;
		this.dispatchEvent({ type: "click" });
	}

	scrollIntoView(): void {}

	closest(): MiniElement | null {
		return null;
	}

	getClientRects(): readonly ReturnType<
		MiniElement["getBoundingClientRect"]
	>[] {
		return [this.getBoundingClientRect()];
	}

	querySelectorAll(selector?: string): readonly MiniElement[] {
		if (!selector) return [];
		const match = /^\[data-testid=["']?([^"'\]]+)["']?\]$/.exec(selector);
		if (match?.[1]) {
			return findAllElements(
				this,
				(el) => el.getAttribute("data-testid") === match[1],
			);
		}
		return [];
	}

	getBoundingClientRect() {
		const view = this.ownerDocument.defaultView as { scrollY?: number } | null;
		const scrollY = typeof view?.scrollY === "number" ? view.scrollY : 0;
		const top = -scrollY;
		return {
			top,
			left: 0,
			right: 320,
			bottom: top + 48,
			width: 320,
			height: 48,
			x: 0,
			y: top,
			toJSON: () => ({}),
		};
	}
}

export class MiniDocument extends MiniNode {
	documentElement: MiniElement;
	head: MiniElement;
	body: MiniElement;
	activeElement: MiniElement | null = null;
	lastClickedAnchor: MiniElement | null = null;
	defaultView: unknown = null;
	private readonly listeners = new Map<
		string,
		Set<(...args: unknown[]) => void>
	>();

	constructor() {
		super(9, "#document", null as unknown as MiniDocument);
		this.ownerDocument = this;
		this.documentElement = new MiniElement("html", this);
		this.head = new MiniElement("head", this);
		this.body = new MiniElement("body", this);
		this.documentElement.appendChild(this.head);
		this.documentElement.appendChild(this.body);
	}

	createElement(tag: string): MiniElement {
		return new MiniElement(tag, this);
	}

	createElementNS(_ns: string, tag: string): MiniElement {
		return new MiniElement(tag, this);
	}

	createTextNode(text: string): MiniNode {
		const n = new MiniNode(3, "#text", this);
		n.textContentValue = text;
		return n;
	}

	createComment(text: string): MiniNode {
		const n = new MiniNode(8, "#comment", this);
		n.textContentValue = text;
		return n;
	}

	addEventListener(type: string, fn: (...args: unknown[]) => void): void {
		const bucket = this.listeners.get(type) ?? new Set();
		bucket.add(fn);
		this.listeners.set(type, bucket);
	}

	removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
		this.listeners.get(type)?.delete(fn);
	}

	getElementById(id: string): MiniElement | null {
		const walk = (node: MiniNode): MiniElement | null => {
			if (node instanceof MiniElement && node.id === id) return node;
			for (const child of node.childNodes) {
				const found = walk(child);
				if (found) return found;
			}
			return null;
		};
		return walk(this.documentElement);
	}

	querySelector(selector: string): MiniElement | null {
		const match = /^\[data-testid=["']?([^"'\]]+)["']?\]$/.exec(selector);
		if (match?.[1]) return findByTestId(this.body, match[1]);
		return null;
	}
}

export function createMemoryStorage(): Storage {
	const store = new Map<string, string>();
	return {
		get length() {
			return store.size;
		},
		clear() {
			store.clear();
		},
		getItem(key: string) {
			return store.get(key) ?? null;
		},
		key(index: number) {
			return [...store.keys()][index] ?? null;
		},
		removeItem(key: string) {
			store.delete(key);
		},
		setItem(key: string, value: string) {
			store.set(key, String(value));
		},
	};
}

export interface InstalledMiniDom {
	readonly doc: MiniDocument;
	readonly win: Record<string, unknown>;
	readonly winListeners: Map<string, Set<(...args: unknown[]) => void>>;
	readonly container: MiniElement;
	readonly restore: () => void;
}

export function installMiniDom(options?: {
	readonly innerWidth?: number;
	readonly innerHeight?: number;
	readonly extraWindow?: Record<string, unknown>;
}): InstalledMiniDom {
	const g = globalThis as Record<string, unknown>;
	const prev = {
		window: g.window,
		document: g.document,
		getComputedStyle: g.getComputedStyle,
		Element: g.Element,
		HTMLElement: g.HTMLElement,
		HTMLIFrameElement: g.HTMLIFrameElement,
		HTMLStyleElement: g.HTMLStyleElement,
		Node: g.Node,
		IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
	};

	const doc = new MiniDocument();
	const computedStyleStub = () => ({ getPropertyValue: () => "" });
	const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
	const win: Record<string, unknown> = {
		document: doc,
		getComputedStyle: computedStyleStub,
		innerWidth: options?.innerWidth ?? 1280,
		innerHeight: options?.innerHeight ?? 800,
		matchMedia: () => ({
			matches: false,
			media: "",
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
		}),
		addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
			const bucket = winListeners.get(type) ?? new Set();
			bucket.add(fn);
			winListeners.set(type, bucket);
		},
		removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
			winListeners.get(type)?.delete(fn);
		},
		dispatchEvent: (event: { type?: string } & Record<string, unknown>) => {
			const type = typeof event.type === "string" ? event.type : "";
			for (const fn of winListeners.get(type) ?? []) {
				fn(event);
			}
			return true;
		},
		requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
		cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) =>
			clearTimeout(id),
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		scrollTo: () => {},
		location: {
			href: "http://localhost/",
			pathname: "/",
			search: "",
			hash: "",
		},
		history: {
			pushState: () => {},
			replaceState: () => {},
		},
		navigator: {
			userAgent: "MiniDOM",
			clipboard: { writeText: async () => {} },
		},
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
		...options?.extraWindow,
	};
	doc.defaultView = win;

	g.window = win;
	g.document = doc;
	g.getComputedStyle = computedStyleStub;
	g.Element = MiniElement;
	g.HTMLElement = MiniElement;
	g.HTMLIFrameElement = MiniElement;
	g.HTMLStyleElement = MiniElement;
	g.Node = MiniNode;
	g.IS_REACT_ACT_ENVIRONMENT = true;

	const container = doc.createElement("div");
	doc.body.appendChild(container);

	let restored = false;
	const restore = () => {
		if (restored) return;
		restored = true;
		g.window = prev.window;
		g.document = prev.document;
		g.getComputedStyle = prev.getComputedStyle;
		g.Element = prev.Element;
		g.HTMLElement = prev.HTMLElement;
		g.HTMLIFrameElement = prev.HTMLIFrameElement;
		g.HTMLStyleElement = prev.HTMLStyleElement;
		g.Node = prev.Node;
		g.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
	};

	return { doc, win, winListeners, container, restore };
}

export interface RenderedMiniDom {
	readonly dom: InstalledMiniDom;
	readonly root: Root;
	readonly rerender: (node: ReactNode) => void;
	readonly unmount: () => void;
}

/**
 * 挂载 React 组件并自动绑定 Vitest `onTestFinished` 卸载与全局恢复。
 */
export function renderMiniDom(
	node: ReactNode,
	options?: Parameters<typeof installMiniDom>[0],
): RenderedMiniDom {
	const dom = installMiniDom(options);
	const root = createRoot(dom.container as unknown as Element);
	let unmounted = false;
	const unmount = () => {
		if (!unmounted) {
			unmounted = true;
			act(() => {
				root.unmount();
			});
		}
		dom.restore();
	};
	onTestFinished(unmount);

	act(() => {
		root.render(node);
	});

	return {
		dom,
		root,
		rerender(nextNode: ReactNode) {
			act(() => {
				root.render(nextNode);
			});
		},
		unmount,
	};
}

export function reactProps(el: MiniElement): Record<string, unknown> {
	const rec = el as unknown as Record<string, unknown>;
	for (const key of Object.keys(rec)) {
		if (key.startsWith("__reactProps$")) {
			const val = rec[key];
			if (typeof val === "object" && val !== null) {
				return val as Record<string, unknown>;
			}
		}
	}
	return {};
}

export function findAllElements(
	root: MiniNode,
	predicate: (el: MiniElement) => boolean,
): MiniElement[] {
	const out: MiniElement[] = [];
	const visit = (node: MiniNode) => {
		if (node instanceof MiniElement && predicate(node)) out.push(node);
		for (const child of node.childNodes) visit(child);
	};
	visit(root);
	return out;
}

export function findByTestId(
	root: MiniNode,
	testId: string,
): MiniElement | null {
	return (
		findAllElements(
			root,
			(el) => el.getAttribute("data-testid") === testId,
		)[0] ?? null
	);
}

export function requireByTestId(root: MiniNode, testId: string): MiniElement {
	const el = findByTestId(root, testId);
	if (el === null) {
		throw new Error(`Expected element with data-testid="${testId}" to exist`);
	}
	return el;
}

/**
 * 严格触发 React 事件处理器：若目标元素未挂载对应 prop，直接抛错避免静默假绿。
 */
export function firePropEvent(
	el: MiniElement,
	propName: string,
	event: Record<string, unknown> = {},
): void {
	const props = reactProps(el);
	const handler = props[propName];
	if (typeof handler !== "function") {
		throw new Error(
			`Expected React prop "${propName}" on <${el.tagName} data-testid="${el.getAttribute("data-testid") ?? ""}"> to be a function`,
		);
	}
	act(() => {
		(handler as (ev: Record<string, unknown>) => void)({
			preventDefault: () => {},
			stopPropagation: () => {},
			target: el,
			currentTarget: el,
			...event,
		});
	});
}

export function changeTextInput(el: MiniElement, nextValue: string): void {
	el.value = nextValue;
	firePropEvent(el, "onChange", {
		target: { value: nextValue },
		currentTarget: { value: nextValue },
	});
}
