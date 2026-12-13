import type {
	CreatePersonaRequest,
	MediaBlobUploadResponse,
	PersonaDto,
	PersonaListResponse,
	UpdatePersonaRequest,
} from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AssetsApi, createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import { PersonasStudio } from "../src/features/studios/PersonasStudio";
import { StudioDepsContext } from "../src/features/studios/studio-store";
import { createResourceStore } from "../src/lib/resource-store";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W0-M3 PersonasStudio 全字段持久化", () => {
	it("创建与编辑人设时完整保存 avatarMediaId、injectPosition、injectDepth 与 injectRole，并在重载后回填", async () => {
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

		const store1 = createResourceStore({ defaultStaleTimeMs: 0 });
		const view = render(
			<StudioDepsContext.Provider value={{ api, store: store1 }}>
				<PersonasStudio />
			</StudioDepsContext.Provider>,
		);

		// 上传头像（使用最小 File 替身）
		const avatarInput = screen.getByTestId("persona-avatar-input");
		const fakeFile = new File([new Uint8Array([1, 2, 3])], "avatar.png", {
			type: "image/png",
		});
		fireEvent.change(avatarInput, { target: { files: [fakeFile] } });
		await waitFor(() => {
			expect(
				screen.getByTestId("persona-avatar-preview").getAttribute("src"),
			).toContain("blob-avatar-99");
		});

		fireEvent.change(screen.getByTestId("persona-name-input"), {
			target: { value: "沈砚" },
		});
		fireEvent.change(screen.getByTestId("persona-role-slot-input"), {
			target: { value: "主角" },
		});
		fireEvent.change(screen.getByTestId("persona-description-input"), {
			target: { value: "带着旧怀表的调查员。" },
		});
		fireEvent.change(screen.getByTestId("persona-inject-position-select"), {
			target: { value: "in_chat" },
		});
		fireEvent.change(screen.getByTestId("persona-inject-depth-input"), {
			target: { value: "4" },
		});
		fireEvent.change(screen.getByTestId("persona-inject-role-select"), {
			target: { value: "user" },
		});

		fireEvent.click(screen.getByTestId("persona-save-btn"));
		await waitFor(() => {
			expect(createSpy).toHaveBeenCalledWith({
				name: "沈砚",
				description: "带着旧怀表的调查员。",
				defaultRoleSlot: "主角",
				avatarMediaId: "blob-avatar-99",
				injectPosition: "in_chat",
				injectDepth: 4,
				injectRole: "user",
			});
		});

		// 更新已保存人设的所有字段
		fireEvent.change(screen.getByTestId("persona-inject-position-select"), {
			target: { value: "after" },
		});
		fireEvent.change(screen.getByTestId("persona-inject-depth-input"), {
			target: { value: "0" },
		});
		fireEvent.change(screen.getByTestId("persona-inject-role-select"), {
			target: { value: "assistant" },
		});
		fireEvent.click(screen.getByTestId("persona-save-btn"));
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("per-1", {
				name: "沈砚",
				description: "带着旧怀表的调查员。",
				defaultRoleSlot: "主角",
				avatarMediaId: "blob-avatar-99",
				injectPosition: "after",
				injectDepth: 0,
				injectRole: "assistant",
			});
		});

		// 模拟页面重载（销毁并重新挂载全新 ResourceStore 与 PersonasStudio）
		view.unmount();
		const store2 = createResourceStore({ defaultStaleTimeMs: 0 });
		render(
			<StudioDepsContext.Provider value={{ api, store: store2 }}>
				<PersonasStudio />
			</StudioDepsContext.Provider>,
		);

		const savedItem = await screen.findByTestId("persona-item-per-1");
		fireEvent.click(savedItem);
		await waitFor(() => {
			expect(
				screen.getByTestId("persona-avatar-preview").getAttribute("src"),
			).toContain("blob-avatar-99");
		});
		expect(
			(
				screen.getByTestId(
					"persona-inject-position-select",
				) as HTMLSelectElement
			).value,
		).toBe("after");
		expect(
			(screen.getByTestId("persona-inject-depth-input") as HTMLInputElement)
				.value,
		).toBe("0");
		expect(
			(screen.getByTestId("persona-inject-role-select") as HTMLSelectElement)
				.value,
		).toBe("assistant");
	});
});
