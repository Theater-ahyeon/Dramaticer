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
	title: "保存失败重试草案",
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

function sessionView(draft: WorldsmithDraftView): WorldsmithSessionView {
	return {
		id: "ws-retry",
		title: draft.title,
		status: "idle",
		modelAlias: null,
		thinking: "low",
		finalizedStoryId: null,
		finalizedStoryArchived: false,
		draft,
		messages: [],
		createdAt: "2026-12-13T00:00:00.000Z",
		updatedAt: "2026-12-13T00:00:00.000Z",
	};
}

describe("创世工坊保存失败后重试", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("保存失败保留输入且不报成功，重试成功后提示已保存", async () => {
		const updatedDraft: WorldsmithDraftView = {
			...DRAFT,
			title: "重试后保存成功",
		};
		vi.spyOn(api, "listWorldsmithSessions").mockResolvedValue({
			sessions: [],
		});
		vi.spyOn(api, "getChannels").mockRejectedValue(new Error("离线合成用例"));
		vi.spyOn(api, "getWorldsmithSession").mockResolvedValue(sessionView(DRAFT));
		const updateSession = vi
			.spyOn(api, "updateWorldsmithSession")
			.mockRejectedValueOnce(new Error("磁盘写入失败"))
			.mockResolvedValueOnce(sessionView(updatedDraft));
		render(
			<MemoryRouter initialEntries={["/worldsmith/ws-retry"]}>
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
		const titleInput = await screen.findByDisplayValue<HTMLInputElement>(
			DRAFT.title,
		);
		fireEvent.change(titleInput, {
			target: { value: "重试后保存成功" },
		});
		const saveButton = screen.getByTestId(NEXT_TESTIDS.worldsmithSaveBtn);
		fireEvent.click(saveButton);
		await waitFor(() => {
			expect(updateSession).toHaveBeenCalledTimes(1);
		});
		await waitFor(() => {
			expect(screen.getByText(/保存失败：磁盘写入失败/)).toBeTruthy();
		});
		expect(titleInput.value).toBe("重试后保存成功");
		expect(screen.queryByText("草案已保存")).toBeNull();

		fireEvent.click(saveButton);
		await waitFor(() => {
			expect(updateSession).toHaveBeenCalledTimes(2);
		});
		await waitFor(() => {
			expect(screen.getByText("草案已保存")).toBeTruthy();
		});
		expect(screen.queryByText(/保存失败：/)).toBeNull();
		expect(
			screen.getByDisplayValue<HTMLInputElement>("重试后保存成功").value,
		).toBe("重试后保存成功");
	});
});
