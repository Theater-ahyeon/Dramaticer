import { afterEach, describe, expect, it } from "vitest";
import { startFakeChannel } from "../../web/e2e/fake-channel.mjs";

let closeChannel: (() => Promise<void>) | undefined;

afterEach(async () => {
	await closeChannel?.();
	closeChannel = undefined;
});

describe("假渠道请求抓包", () => {
	it("记录流式主回合请求并保留非流式抓包契约", async () => {
		const channel = await startFakeChannel();
		closeChannel = channel.close;
		const response = await fetch(
			`${channel.baseUrl}/writer/v1/chat/completions`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					model: "fake-writer",
					stream: true,
					messages: [{ role: "user", content: "流式主回合" }],
				}),
			},
		);
		expect(response.status).toBe(200);
		await response.text();
		expect(channel.getCapturedRequests()).toMatchObject([
			{ channel: "writer", path: "/writer/v1/chat/completions" },
		]);

		const capture = await fetch(`${channel.baseUrl}/__capture/requests`);
		expect(capture.status).toBe(200);
		expect(await capture.json()).toMatchObject({
			total: 1,
			latestSeq: 1,
			requests: [{ channel: "writer" }],
		});
		const streamCapture = await fetch(`${channel.baseUrl}/__capture/stream`);
		expect(streamCapture.status).toBe(200);
		expect(await streamCapture.json()).toMatchObject({
			total: 1,
			requests: [{ channel: "writer", stream: true }],
		});
	});

	it("主通道路径变体进入流式抓包并保留后台通道过滤", async () => {
		const channel = await startFakeChannel();
		closeChannel = channel.close;
		for (const path of [
			"/writer/v1/chat/completions/",
			"/v1/chat/completions?probe=1",
			"/background/v1/chat/completions",
		]) {
			const response = await fetch(`${channel.baseUrl}${path}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					stream: true,
					messages: [{ role: "user", content: "继续" }],
				}),
			});
			expect(response.status).toBe(200);
			await response.text();
		}
		const streamCapture = await fetch(`${channel.baseUrl}/__capture/stream`);
		expect(await streamCapture.json()).toMatchObject({
			total: 3,
			requests: [
				{ channel: "writer", path: "/writer/v1/chat/completions" },
				{ channel: "writer", path: "/v1/chat/completions" },
				{ channel: "background", path: "/background/v1/chat/completions" },
			],
		});
		const backgroundCapture = await fetch(
			`${channel.baseUrl}/__capture/requests?channel=background`,
		);
		expect(await backgroundCapture.json()).toMatchObject({
			total: 3,
			requests: [{ channel: "background" }],
		});
	});
});
