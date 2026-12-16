import type {
	WorldsmithDraftView,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextWorldsmithView } from "../src/shell/NextWorldsmithView";
import { NEXT_TESTIDS } from "../src/shell/testids";

const DRAFT: WorldsmithDraftView = {
	title: "保存失败复现草案",
	summary: "",
	protagonistKey: null,
	openingGreeting: "",
	personaId: null,
	personaText: "",
	worldAxioms: [],
	entities: [],
	relations: [],
	openThreads: [],
	styleExemplars: [],
	skills: [],
};

function sessionView(): WorldsmithSessionView {
	return {
		id: "ws-repro",
		title: DRAFT.title,
		status: "idle",
		modelAlias: null,
		thinking: "low",
		finalizedStoryId: null,
		finalizedStoryArchived: false,
		draft: DRAFT,
		messages: [],
		createdAt: "2026-12-13T00:00:00.000Z",
		updatedAt: "2026-12-13T00:00:00.000Z",
	};
}

describe("创世工坊草案保存失败误报", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("保存请求失败应显示保存失败，不得同时提示草案已保存", async () => {
		vi.spyOn(api, "listWorldsmithSessions").mockResolvedValue({
			sessions: [],
		});
		vi.spyOn(api, "getChannels").mockRejectedValue(new Error("离线合成用例"));
		vi.spyOn(api, "getWorldsmithSession").mockResolvedValue(sessionView());
		const updateSession = vi
			.spyOn(api, "updateWorldsmithSession")
			.mockRejectedValue(new Error("磁盘写入失败"));
		render(
			<MemoryRouter initialEntries={["/worldsmith/ws-repro"]}>
				<ToastProvider>
					<Routes>
						<Route
							path="/worldsmith/:sessionId"
							element={<NextWorldsmithView />}
						/>
					</Routes>
				</ToastProvider>
			</MemoryRouter>,
		);
		const titleInput = await screen.findByDisplayValue(DRAFT.title);
		fireEvent.change(titleInput, {
			target: { value: "修改后仍未保存的草案" },
		});
		const saveButton = screen.getByTestId(NEXT_TESTIDS.worldsmithSaveBtn);
		fireEvent.click(saveButton);
		await waitFor(() => {
			expect(updateSession).toHaveBeenCalledTimes(1);
		});
		await waitFor(() => {
			expect(screen.getByText(/保存失败：磁盘写入失败/)).toBeTruthy();
		});
		expect(screen.queryByText("草案已保存")).toBeNull();
	});
});
