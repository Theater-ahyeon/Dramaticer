import type {
	StoryPathNode,
	StoryView,
	SyncApplyDeltaResponse,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../src/api";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import * as storyExport from "../src/lib/story-export";
import { ToastProvider } from "../src/lib/toast";
import { NextFloorList } from "../src/shell/NextFloorList";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NextSyncPanel } from "../src/shell/NextSyncPanel";
import { NEXT_TESTIDS } from "../src/shell/testids";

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
		const i = this.parentNode.childNodes.indexOf(this);
		return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
	}
	get previousSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const i = this.parentNode.childNodes.indexOf(this);
		return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null;
	}
	get textContent(): string {
		if (this.nodeType === 3) return this.textContentValue;
		return this.childNodes.map((c) => c.textContent).join("");
	}
	set textContent(value: string) {
		if (this.nodeType === 3) this.textContentValue = String(value);
		else {
			this.childNodes = [];
			if (value)
				this.appendChild(this.ownerDocument.createTextNode(String(value)));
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

class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	dataset: Record<string, string> = {};
	style: Record<string, string> = {};
	value = "";
	defaultValue = "";
	checked = false;
	disabled = false;
	className = "";
	id = "";
	constructor(tag: string, ownerDocument: MiniDocument) {
		super(1, tag.toUpperCase(), ownerDocument);
		this.tagName = tag.toUpperCase();
	}
	setAttribute(name: string, value: string): void {
		const s = String(value);
		this.attributes.set(name, s);
		if (name === "id") this.id = s;
		if (name === "class") this.className = s;
		if (name === "value") this.value = s;
		if (name === "disabled") this.disabled = true;
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "disabled") this.disabled = false;
	}
	getAttribute(name: string): string | null {
		if (name === "class") return this.className || null;
		if (name === "id") return this.id || null;
		return this.attributes.get(name) ?? null;
	}
	addEventListener(): void {}
	removeEventListener(): void {}
	dispatchEvent(): boolean {
		return true;
	}
	focus(): void {
		this.ownerDocument.activeElement = this;
	}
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
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: (globalThis as { HTMLIFrameElement?: unknown })
			.HTMLIFrameElement,
		HTMLStyleElement: (globalThis as { HTMLStyleElement?: unknown })
			.HTMLStyleElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/" },
		innerWidth: 1440,
		innerHeight: 900,
		addEventListener: () => {},
		removeEventListener: () => {},
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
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
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return { doc, restore: () => Object.assign(globalThis, prev) };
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

function queryTestId(root: MiniNode, testId: string): MiniElement | null {
	try {
		return byTestId(root, testId);
	} catch {
		return null;
	}
}

function reactProps(el: MiniElement): Record<string, unknown> {
	const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
	return key
		? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {})
		: {};
}

async function clickEl(el: MiniElement): Promise<void> {
	const onClick = reactProps(el).onClick as
		| (() => void | Promise<void>)
		| undefined;
	if (!onClick) throw new Error("元素缺少 onClick");
	await act(async () => {
		await onClick();
	});
}

async function changeInput(el: MiniElement, value: string): Promise<void> {
	el.value = value;
	const onChange = reactProps(el).onChange as
		| ((e: { target: { value: string } }) => void)
		| undefined;
	if (!onChange) throw new Error("元素缺少 onChange");
	await act(async () => {
		onChange({ target: { value } });
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W1-M4 Web 加密同步面板、彻底删除故事与撤回尾楼 UI", () => {
	it("NextSyncPanel 支持导出加密增量包、导入合并及 409 重放冲突横幅提示", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const oplogData: SyncOplogListResponse = {
			deviceId: "device-abcdef1234",
			latestSeq: 3,
			latestHlc: "1700000:0001:dev1",
			entries: [],
		};
		const envelope = {
			version: 1 as const,
			kdf: "scrypt" as const,
			kdfParams: { N: 16384, r: 8, p: 1, keyLen: 32 },
			cipher: "aes-256-gcm" as const,
			saltBase64: "c2FsdA==",
			ivBase64: "aXY=",
			authTagBase64: "dGFn",
			ciphertextBase64: "Y2lwaGVy",
			exportedAt: "2026-12-13T00:00:00.000Z",
			sourceDeviceId: "device-abcdef1234",
			fromSeq: 1,
			toSeq: 3,
			latestHlc: "1700000:0001:dev1",
		};
		const exportRes: SyncExportDeltaResponse = {
			envelope,
			summary: {
				sourceDeviceId: "device-abcdef1234",
				entryCount: 3,
				storyCount: 1,
				nodeCount: 2,
				playerEditCount: 0,
				assetCount: 0,
				mediaBlobCount: 0,
				fromSeq: 1,
				toSeq: 3,
			},
		};
		const applyRes: SyncApplyDeltaResponse = {
			ok: true,
			summary: {
				applied: 2,
				skipped: 1,
				rejected: 0,
				branchCount: 0,
				storiesMerged: 1,
				nodesInserted: 2,
				playerEditsInserted: 0,
				assetsMerged: 0,
				mediaBlobsMerged: 0,
				divergingStoryIds: [],
				mergedHlc: "1700001:0001:dev1",
			},
		};

		vi.spyOn(api, "getSyncOplog").mockResolvedValue(oplogData);
		const exportSpy = vi
			.spyOn(api, "exportSyncDelta")
			.mockResolvedValue(exportRes);
		const downloadSpy = vi
			.spyOn(storyExport, "downloadTextFile")
			.mockImplementation(() => {});
		const applySpy = vi
			.spyOn(api, "applySyncDelta")
			.mockResolvedValue(applyRes);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextSyncPanel />
					</ToastProvider>,
				);
			});

			expect(
				byTestId(container, NEXT_TESTIDS.syncStatus).textContent,
			).toContain("最新序号 3");

			await changeInput(
				byTestId(container, NEXT_TESTIDS.syncPassphraseInput),
				"my-sync-pass",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.syncExportBtn));
			expect(exportSpy).toHaveBeenCalledWith({ passphrase: "my-sync-pass" });
			expect(downloadSpy).toHaveBeenCalledWith(
				"dramaticer-sync-delta-1-3.json",
				JSON.stringify(envelope, null, 2),
				"application/json;charset=utf-8",
			);
			expect(
				byTestId(container, NEXT_TESTIDS.syncSummaryBanner).textContent,
			).toContain("已导出加密增量包");

			await changeInput(
				byTestId(container, NEXT_TESTIDS.syncApplyJsonInput),
				JSON.stringify(envelope),
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.syncApplyBtn));
			expect(applySpy).toHaveBeenCalledWith({
				passphrase: "my-sync-pass",
				envelope,
			});
			expect(
				byTestId(container, NEXT_TESTIDS.syncSummaryBanner).textContent,
			).toContain("新增楼层 2 条");

			// 模拟 409 重放冲突错误并验证显式冲突横幅
			applySpy.mockRejectedValueOnce(
				new ApiError(409, {
					code: "conflict",
					message: "检测到正在进行的重放会话",
				}),
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.syncApplyBtn));
			expect(
				byTestId(container, NEXT_TESTIDS.syncConflictBanner).textContent,
			).toContain("同步冲突（409）");
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("NextShelfStoryCard 归档卡片支持打开彻底删除确认弹窗并调用 deleteStoryPermanently", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const story: StoryView = {
			id: "story-archived-1",
			title: "雾港旧档",
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n1",
			archivedAt: "2026-12-13T01:00:00.000Z",
		};
		const purgeSpy = vi.spyOn(api, "deleteStoryPermanently").mockResolvedValue({
			storyId: story.id,
			purged: true,
			purgedNodes: 3,
			removedMediaFiles: 0,
			garbageCollectedBlobs: 0,
		});
		const onPurged = vi.fn();

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextShelfStoryCard
							story={story}
							isArchived={true}
							onOpen={vi.fn()}
							onRenamed={vi.fn()}
							onMetaUpdated={vi.fn()}
							onArchived={vi.fn()}
							onRestored={vi.fn()}
							onPurged={onPurged}
							onError={vi.fn()}
						/>
					</ToastProvider>,
				);
			});

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${story.id}`,
				),
			);
			expect(
				queryTestId(container, NEXT_TESTIDS.shelfPurgeModal),
			).not.toBeNull();
			expect(
				byTestId(container, NEXT_TESTIDS.shelfPurgeModal).textContent,
			).toContain("彻底删除故事");

			await clickEl(byTestId(container, NEXT_TESTIDS.shelfPurgeConfirmBtn));
			expect(purgeSpy).toHaveBeenCalledWith(story.id);
			expect(onPurged).toHaveBeenCalledWith(story.id);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("NextFloorList 末楼显示「撤回本楼」按钮并触发 onRetractLast", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as HTMLElement);

		const nodes: StoryPathNode[] = [
			{
				id: "n-root",
				storyId: "s1",
				parentId: null,
				role: "assistant",
				raw: "开场白",
				createdAt: "2026-12-13T00:00:00.000Z",
				images: [],
			},
			{
				id: "n-tail",
				storyId: "s1",
				parentId: "n-root",
				role: "assistant",
				raw: "尾楼正文",
				createdAt: "2026-12-13T00:01:00.000Z",
				images: [],
			},
		];
		const onRetractLast = vi.fn();

		try {
			await act(async () => {
				root.render(
					<NextFloorList
						nodes={nodes}
						floorMetaById={new Map()}
						entityMatcher={compileEntityMatcher([])}
						entityUnderlines={false}
						stageMode="book"
						userAvatarUrl={null}
						isMobile={false}
						focusedNodeId={null}
						inlineEditNodeId={null}
						replaceSession={null}
						onFocusNode={vi.fn()}
						onEntityClick={vi.fn()}
						onOpenVersions={vi.fn()}
						onRerollLast={vi.fn()}
						onAddCandidate={vi.fn()}
						onRetractLast={onRetractLast}
						onStartInlineEdit={vi.fn()}
						onSaveInlineEdit={vi.fn()}
						onCancelInlineEdit={vi.fn()}
						onStartReplace={vi.fn()}
						onUpdateReplaceInstruction={vi.fn()}
						onRunReplacePreview={vi.fn()}
						onAdoptReplace={vi.fn()}
						onCancelReplace={vi.fn()}
						onLongPressAction={vi.fn()}
					/>,
				);
			});

			const btn = byTestId(container, NEXT_TESTIDS.floorRetractBtn);
			expect(btn.textContent).toContain("撤回本楼");
			await clickEl(btn);
			expect(onRetractLast).toHaveBeenCalledWith(nodes[1]);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});
});
