import type {
	CreatePersonaRequest,
	MediaBlobUploadResponse,
	PersonaDto,
	PersonaListResponse,
	UpdatePersonaRequest,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AssetsApi, createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import { PersonasStudio } from "../src/features/studios/PersonasStudio";
import { StudioDepsContext } from "../src/features/studios/studio-store";
import { createResourceStore } from "../src/lib/resource-store";

class MiniNode {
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
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
	}
	get isConnected(): boolean {
		let cur: MiniNode | null = this;
		while (cur !== null) {
			if (cur === this.ownerDocument.documentElement) return true;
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
			if (value)
				this.appendChild(this.ownerDocument.createTextNode(String(value)));
		}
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
		const idx = this.childNodes.indexOf(ref);
		child.parentNode = this;
		if (idx < 0) this.childNodes.push(child);
		else this.childNodes.splice(idx, 0, child);
		return child;
	}
	removeChild(child: MiniNode): MiniNode {
		const idx = this.childNodes.indexOf(child);
		if (idx >= 0) {
			this.childNodes.splice(idx, 1);
			child.parentNode = null;
		}
		return child;
	}
	remove(): void {
		this.parentNode?.removeChild(this);
	}
}

class MiniElement extends MiniNode {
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
	className = "";
	id = "";
	listeners = new Map<string, Set<EventListener>>();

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

	get options(): MiniElement[] {
		return this.childNodes.filter(
			(child): child is MiniElement =>
				child instanceof MiniElement && child.tagName === "OPTION",
		);
	}

	constructor(tag: string, ownerDocument: MiniDocument) {
		super(1, tag.toUpperCase(), ownerDocument);
		this.tagName = tag.toUpperCase();
		const styleObj: Record<string, string> = {};
		this.style = Object.assign(styleObj, {
			setProperty: (k: string, v: string) => {
				styleObj[k] = v;
			},
			removeProperty: (k: string) => {
				delete styleObj[k];
			},
		});
	}
	setAttribute(name: string, value: string): void {
		const str = String(value);
		this.attributes.set(name, str);
		if (name === "id") this.id = str;
		if (name === "class") this.className = str;
		if (name === "value") this.value = str;
		if (name === "disabled") this.disabled = true;
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "id") this.id = "";
		if (name === "disabled") this.disabled = false;
	}
	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}
	addEventListener(type: string, fn: EventListener): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(fn);
	}
	removeEventListener(type: string, fn: EventListener): void {
		this.listeners.get(type)?.delete(fn);
	}
	dispatchEvent(): boolean {
		return true;
	}
	focus(): void {}
	blur(): void {}
}

class MiniDocument extends MiniNode {
	documentElement: MiniElement;
	head: MiniElement;
	body: MiniElement;
	activeElement: MiniElement | null = null;
	defaultView: unknown = null;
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
		n.textContentValue = String(text);
		return n;
	}
	createComment(text: string): MiniNode {
		const n = new MiniNode(8, "#comment", this);
		n.textContentValue = String(text);
		return n;
	}
	addEventListener(): void {}
	removeEventListener(): void {}
}

function installMiniDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		FileReader: globalThis.FileReader,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	class MockFileReader {
		result: string | null = null;
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		readAsDataURL(): void {
			this.result = "data:image/png;base64,AQID";
			this.onload?.();
		}
	}
	const doc = new MiniDocument();
	const win = {
		document: doc,
		location: { search: "", pathname: "/assets/personas" },
		innerWidth: 1440,
		innerHeight: 900,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		Node: MiniNode,
	};
	doc.defaultView = win;
	Object.assign(globalThis, {
		window: win,
		document: doc,
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
		FileReader: MockFileReader,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function byTestId(root: MiniNode, testId: string): MiniElement {
	const walk = (node: MiniNode): MiniElement | null => {
		if (
			node instanceof MiniElement &&
			node.getAttribute("data-testid") === testId
		) {
			return node;
		}
		for (const child of node.childNodes) {
			const hit = walk(child);
			if (hit) return hit;
		}
		return null;
	};
	const found = walk(root);
	if (!found) throw new Error(`找不到元素 data-testid="${testId}"`);
	return found;
}

function reactProps(el: MiniElement): Record<string, unknown> {
	for (const key of Object.keys(el)) {
		if (key.startsWith("__reactProps$")) {
			return (
				(el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}
			);
		}
	}
	return {};
}

async function changeEl(el: MiniElement, value: string): Promise<void> {
	await act(async () => {
		el.value = value;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		onChange?.({ target: el, currentTarget: el });
		await Promise.resolve();
	});
}

async function clickEl(el: MiniElement): Promise<void> {
	await act(async () => {
		const onClick = reactProps(el).onClick as
			| ((e: unknown) => void)
			| undefined;
		onClick?.({
			target: el,
			currentTarget: el,
			preventDefault: () => {},
			stopPropagation: () => {},
		});
		await Promise.resolve();
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W0-M3 PersonasStudio 全字段持久化", () => {
	it("创建与编辑人设时完整保存 avatarMediaId、injectPosition、injectDepth 与 injectRole，并在重载后回填", async () => {
		const dom = installMiniDom();
		const container = dom.doc.createElement("div");
		dom.doc.body.appendChild(container);
		let root = createRoot(container as unknown as Element);

		const db = new Map<string, PersonaDto>();
		let seq = 1;
		const api: AssetsApi = createAssetsApi(new HttpTransport());
		vi.spyOn(api, "listPersonas").mockImplementation(
			async (): Promise<PersonaListResponse> => ({
				personas: [...db.values()],
				defaultPersonaId: null,
			}),
		);
		vi.spyOn(api, "uploadMediaBlob").mockResolvedValue({
			blob: {
				id: "blob-avatar-99",
				mimeType: "image/png",
				byteLength: 16,
				sha256: "abc",
				createdAt: "2026-12-13T00:00:00Z",
			},
		} as unknown as MediaBlobUploadResponse);
		const createSpy = vi
			.spyOn(api, "createPersona")
			.mockImplementation(async (req: CreatePersonaRequest) => {
				const rec: PersonaDto = {
					id: `per-${seq++}`,
					name: req.name,
					description: req.description,
					defaultRoleSlot: req.defaultRoleSlot ?? null,
					avatarMediaId: req.avatarMediaId ?? null,
					injectPosition: req.injectPosition ?? null,
					injectDepth: req.injectDepth ?? null,
					injectRole: req.injectRole ?? null,
					defaultCardId: req.defaultCardId ?? null,
					createdAt: "2026-12-13T00:00:00Z",
					updatedAt: "2026-12-13T00:00:00Z",
				};
				db.set(rec.id, rec);
				return rec;
			});
		const updateSpy = vi
			.spyOn(api, "updatePersona")
			.mockImplementation(async (id: string, req: UpdatePersonaRequest) => {
				const prev = db.get(id);
				if (!prev) throw new Error("not found");
				const rec: PersonaDto = {
					...prev,
					...(req.name !== undefined ? { name: req.name } : {}),
					...(req.description !== undefined
						? { description: req.description }
						: {}),
					...(req.defaultRoleSlot !== undefined
						? { defaultRoleSlot: req.defaultRoleSlot }
						: {}),
					...(req.avatarMediaId !== undefined
						? { avatarMediaId: req.avatarMediaId }
						: {}),
					...(req.injectPosition !== undefined
						? { injectPosition: req.injectPosition }
						: {}),
					...(req.injectDepth !== undefined
						? { injectDepth: req.injectDepth }
						: {}),
					...(req.injectRole !== undefined
						? { injectRole: req.injectRole }
						: {}),
					updatedAt: "2026-12-13T01:00:00Z",
				};
				db.set(id, rec);
				return rec;
			});

		try {
			const store1 = createResourceStore({ defaultStaleTimeMs: 0 });
			await act(async () => {
				root.render(
					<StudioDepsContext.Provider value={{ api, store: store1 }}>
						<PersonasStudio />
					</StudioDepsContext.Provider>,
				);
				await Promise.resolve();
			});

			// 上传头像（使用最小 File 替身）
			const avatarInput = byTestId(container, "persona-avatar-input");
			const fakeFile = new File([new Uint8Array([1, 2, 3])], "avatar.png", {
				type: "image/png",
			});
			await act(async () => {
				const onChange = reactProps(avatarInput).onChange as
					| ((e: unknown) => void)
					| undefined;
				onChange?.({ target: { files: [fakeFile] } });
				await new Promise((r) => setTimeout(r, 20));
			});
			expect(
				byTestId(container, "persona-avatar-preview").getAttribute("src"),
			).toContain("blob-avatar-99");

			await changeEl(byTestId(container, "persona-name-input"), "沈砚");
			await changeEl(byTestId(container, "persona-role-slot-input"), "主角");
			await changeEl(
				byTestId(container, "persona-description-input"),
				"带着旧怀表的调查员。",
			);
			await changeEl(
				byTestId(container, "persona-inject-position-select"),
				"in_chat",
			);
			await changeEl(byTestId(container, "persona-inject-depth-input"), "4");
			await changeEl(byTestId(container, "persona-inject-role-select"), "user");

			await clickEl(byTestId(container, "persona-save-btn"));
			expect(createSpy).toHaveBeenCalledWith({
				name: "沈砚",
				description: "带着旧怀表的调查员。",
				defaultRoleSlot: "主角",
				avatarMediaId: "blob-avatar-99",
				injectPosition: "in_chat",
				injectDepth: 4,
				injectRole: "user",
			});

			// 更新已保存人设的所有字段
			await changeEl(
				byTestId(container, "persona-inject-position-select"),
				"after",
			);
			await changeEl(byTestId(container, "persona-inject-depth-input"), "0");
			await changeEl(
				byTestId(container, "persona-inject-role-select"),
				"assistant",
			);
			await clickEl(byTestId(container, "persona-save-btn"));
			expect(updateSpy).toHaveBeenCalledWith("per-1", {
				name: "沈砚",
				description: "带着旧怀表的调查员。",
				defaultRoleSlot: "主角",
				avatarMediaId: "blob-avatar-99",
				injectPosition: "after",
				injectDepth: 0,
				injectRole: "assistant",
			});

			// 模拟页面重载（销毁并重新挂载全新 ResourceStore 与 PersonasStudio）
			await act(async () => {
				root.unmount();
			});
			root = createRoot(container as unknown as Element);
			const store2 = createResourceStore({ defaultStaleTimeMs: 0 });
			await act(async () => {
				root.render(
					<StudioDepsContext.Provider value={{ api, store: store2 }}>
						<PersonasStudio />
					</StudioDepsContext.Provider>,
				);
				await new Promise((r) => setTimeout(r, 10));
			});

			await clickEl(byTestId(container, "persona-item-per-1"));
			expect(
				byTestId(container, "persona-avatar-preview").getAttribute("src"),
			).toContain("blob-avatar-99");
			expect(byTestId(container, "persona-inject-position-select").value).toBe(
				"after",
			);
			expect(byTestId(container, "persona-inject-depth-input").value).toBe("0");
			expect(byTestId(container, "persona-inject-role-select").value).toBe(
				"assistant",
			);
		} finally {
			await act(async () => {
				root.unmount();
			});
			dom.restore();
		}
	});
});
