import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { StorySandboxDiagnostics } from "../src/sandbox/StorySandboxChrome";
import { diagnoseSandboxViolation } from "../src/sandbox/sandbox-diagnostics";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it("允许联网只授予选中的接口域，不同时放行图片和脚本", async () => {
	const domain = "example.org";
	const diagnostic = diagnoseSandboxViolation({
		rejection: "network",
		target: "https://example.org/list",
		reason: "connect-src",
	});
	if (!diagnostic) throw new Error("网络拦截缺少诊断");
	const grant = vi
		.spyOn(api, "updateSandboxDomain")
		.mockResolvedValue(
			{} as Awaited<ReturnType<typeof api.updateSandboxDomain>>,
		);
	const done = vi.fn();
	render(
		<StorySandboxDiagnostics
			storyId="s1"
			diagnostics={[diagnostic]}
			actionBusyId={null}
			onRunAction={async (_id, run) => {
				await run();
				done();
			}}
			onReload={vi.fn()}
			onCloseHost={vi.fn()}
			onDismiss={vi.fn()}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /允许联网/ }));
	await waitFor(() => expect(done).toHaveBeenCalledOnce());
	expect(grant.mock.calls).toEqual([["s1", domain, true, "api"]]);
});
