import type {
	ImportStoryResult,
	StArchiveImportResponse,
} from "@dramaticer/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import {
	type AndroidShareImportResult,
	useAndroidShareBridge,
} from "../src/shell/android-bridge";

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
		return null;
	}
	get isConnected(): boolean {
		return true;
	}
	appendChild(child: MiniNode): MiniNode {
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}
	insertBefore(child: MiniNode): MiniNode {
		return this.appendChild(child);
	}
	removeChild(child: MiniNode): MiniNode {
		const idx = this.childNodes.indexOf(child);
		if (idx >= 0) this.childNodes.splice(idx, 1);
		return child;
	}
}

class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		removeProperty: (k: string) => void;
	};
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
	setAttribute(k: string, v: string): void {
		this.attributes.set(k, v);
	}
	removeAttribute(k: string): void {
		this.attributes.delete(k);
	}
	addEventListener(): void {}
	removeEventListener(): void {}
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
		n.textContentValue = text;
		return n;
	}
	createComment(text: string): MiniNode {
		const n = new MiniNode(8, "#comment", this);
		n.textContentValue = text;
		return n;
	}
	addEventListener(): void {}
	removeEventListener(): void {}
}

function installMiniWindow() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		Node: globalThis.Node,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const listeners = new Map<string, Set<() => void>>();
	const doc = new MiniDocument();
	const win = {
		document: doc,
		DramaticerShare: undefined as
			| { consumePendingImport?: () => string | null }
			| undefined,
		addEventListener: (type: string, fn: () => void) => {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener: (type: string, fn: () => void) => {
			listeners.get(type)?.delete(fn);
		},
		dispatchEvent: (event: { type: string }) => {
			for (const fn of [...(listeners.get(event.type) ?? [])]) fn();
			return true;
		},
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
		Node: MiniNode,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		win,
		listeners,
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function BridgeHarness({
	active,
	onImported,
}: {
	readonly active: boolean;
	readonly onImported: (result: AndroidShareImportResult) => void;
}) {
	useAndroidShareBridge(active, onImported);
	return null;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W0-M3 Android Share Bridge", () => {
	it("active=false 时不注册全局监听也不消费 pendingImport；active=true 时消费并导入卡片与归档", async () => {
		const env = installMiniWindow();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const consumeSpy = vi.fn<() => string | null>(() => null);
		env.win.DramaticerShare = { consumePendingImport: consumeSpy };

		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "story-imported-1",
				title: "雾港夜话",
				createdAt: "2026-12-13T00:00:00Z",
				headNodeId: null,
			},
			cardName: "雾港夜话",
		} as unknown as ImportStoryResult);
		const archiveSpy = vi.spyOn(api, "importStArchive").mockResolvedValue({
			dryRun: false,
			importBatchId: "b1",
			manifest: {} as StArchiveImportResponse["manifest"],
			imported: {
				storyIds: ["story-archive-1"],
				characterProfileIds: [],
				loreLibraryIds: [],
				writingPresetIds: [],
				personaIds: [],
				textTransformIds: [],
				quickReplySetIds: [],
				rescuedAcuStories: 0,
				preservedReasoningFloors: 0,
				rescuedOutlineStories: 0,
				rescuedMediaRecords: 0,
			},
		});

		const onImported = vi.fn();

		try {
			// 1. active=false 不注册 window.addEventListener 且不消费 pendingImport
			await act(async () => {
				root.render(
					createElement(
						ToastProvider,
						null,
						createElement(BridgeHarness, { active: false, onImported }),
					),
				);
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size ?? 0).toBe(0);
			expect(consumeSpy).not.toHaveBeenCalled();

			// 2. active=true 挂载时立即消费挂起分享（JSON 卡）
			const cardJson = JSON.stringify({
				spec: "chara_card_v2",
				data: { name: "雾港夜话" },
			});
			consumeSpy.mockReturnValueOnce(
				JSON.stringify({
					name: "fog.json",
					mime: "application/json",
					base64: Buffer.from(cardJson, "utf8").toString("base64"),
				}),
			);
			await act(async () => {
				root.render(
					createElement(
						ToastProvider,
						null,
						createElement(BridgeHarness, { active: true, onImported }),
					),
				);
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size).toBe(1);
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "json", data: cardJson },
			});
			expect(onImported).toHaveBeenCalledWith(
				expect.objectContaining({ storyId: "story-imported-1" }),
			);

			// 3. dramaticer:shared-import 事件触发导入 PNG 卡
			const pngB64 = Buffer.from([137, 80, 78, 71]).toString("base64");
			consumeSpy.mockReturnValueOnce(
				JSON.stringify({
					name: "hero.png",
					mime: "image/png",
					base64: pngB64,
				}),
			);
			await act(async () => {
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "png", data: pngB64 },
			});

			// 4. dramaticer:shared-import 事件触发导入 CharX 与 ZIP 归档
			const charxB64 = Buffer.from("PK\u0003\u0004").toString("base64");
			consumeSpy.mockReturnValueOnce(
				JSON.stringify({
					name: "card.charx",
					mime: "application/zip",
					base64: charxB64,
				}),
			);
			await act(async () => {
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "charx", data: charxB64 },
			});

			consumeSpy.mockReturnValueOnce(
				JSON.stringify({
					name: "backup.zip",
					mime: "application/zip",
					base64: charxB64,
				}),
			);
			await act(async () => {
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(archiveSpy).toHaveBeenCalledTimes(1);
			expect(onImported).toHaveBeenLastCalledWith(
				expect.objectContaining({ storyId: "story-archive-1" }),
			);

			// 5. 卸载后移除监听
			await act(async () => {
				root.unmount();
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size ?? 0).toBe(0);
		} finally {
			env.restore();
		}
	});
});
