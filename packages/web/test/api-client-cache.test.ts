import type { ChannelsView, StoryTree } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { ApiClient, invalidateChannelsCache } from "../src/api/index";

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json" },
	});
}

describe("ApiClient channels & lazy tree cache", () => {
	it("deduplicates /api/channels and /tree requests and honors explicit invalidation", async () => {
		invalidateChannelsCache();
		let channelFetchCount = 0;
		let treeFetchCount = 0;
		const channelsPayload: ChannelsView = {
			channels: [],
			models: [],
			embeddings: [],
			reranker: null,
			roles: { writer: null, settler: null, planner: null, judge: null },
			configuredRoles: {},
			warnings: [],
		};
		const treePayload: StoryTree = {
			storyId: "story-cache-1",
			headNodeId: null,
			roots: [],
			nodes: [],
		};

		const client = new ApiClient({
			baseUrl: "http://127.0.0.1:8787",
			fetch: async (input) => {
				if (input.endsWith("/api/channels")) {
					channelFetchCount += 1;
					return jsonResponse(channelsPayload);
				}
				if (input.endsWith("/tree")) {
					treeFetchCount += 1;
					return jsonResponse(treePayload);
				}
				throw new Error(`Unexpected fetch URL: ${input}`);
			},
		});

		await client.getChannels();
		await client.getChannels();
		expect(channelFetchCount).toBe(1);
		invalidateChannelsCache();
		await client.getChannels();
		expect(channelFetchCount).toBe(2);

		const t1 = await client.getTreeLazy("story-cache-1");
		const t2 = await client.getTreeLazy("story-cache-1");
		expect(t1.storyId).toBe("story-cache-1");
		expect(t2.storyId).toBe("story-cache-1");
		expect(treeFetchCount).toBe(1);
		client.invalidateTreeCache("story-cache-1");
		await client.getTreeLazy("story-cache-1");
		expect(treeFetchCount).toBe(2);
	});
});
