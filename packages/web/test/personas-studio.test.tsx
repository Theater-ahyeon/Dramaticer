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

import { MiniDocument, MiniElement, MiniNode } from "./helpers/mini-dom";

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
