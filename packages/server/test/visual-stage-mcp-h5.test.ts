import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type NewStateDiff, StoryStore } from "@dramaticer/core";
import {
	createIllustrateHandler,
	visualStageStore,
} from "@dramaticer/media-runtime";
import { attributeFloorParagraphs } from "@dramaticer/visual-stage";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	approveMcpServerTools,
	discoverMcpServerTools,
	listMcpInvocationTraces,
	registerMcpServer,
} from "../src/mcp-client.js";
import { resolveMcpPolicy } from "../src/mcp-policy.js";
import { syncVisualDnaFromLedger } from "../src/visual-stage/dna-sync.js";
import { createMcpMediaPorts } from "../src/visual-stage/mcp-ports.js";
import { createSyntheticMediaMcpFixture } from "./fixtures/synthetic-media-mcp-server.js";

function appendStateDiff(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	path: readonly string[],
	value: string,
): void {
	const diff: NewStateDiff = {
		storyId,
		nodeId,
		path,
		op: "set",
		value,
		source: "player",
	};
	store.ports.ledgerDiffs.appendStateDiffs([diff]);
}

function profile() {
	return {
		character: "凛",
		base: ["silver hair", "blue eyes"],
		defaultOutfit: "旧外套",
		outfitPath: null,
		negative: [],
		seed: 7,
		backends: {},
		locked: false,
		lockedFields: ["hair"] as const,
		slots: {
			face: {
				front: { clothed: [], bare: [] },
				back: { clothed: [], bare: [] },
			},
			upper: {
				front: { clothed: [], bare: [] },
				back: { clothed: [], bare: [] },
			},
			full: {
				front: { clothed: [], bare: [] },
				back: { clothed: [], bare: [] },
			},
		},
	};
}

describe("WS-U3 H5 台账衣着到 MCP 生图与按段配音", () => {
	it("真实合成 MCP 会话完成视觉 DNA 更新、media_blobs 入库与连续有声剧队列", async () => {
		const dir = mkdtempSync(join(import.meta.dirname, ".tmp-visual-h5-"));
		const store = StoryStore.open(join(dir, "story.db"), {
			mediaDir: join(dir, "images"),
		});
		onTestFinished(() => {
			store.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});
		store.createStory({ id: "s1", title: "H5 合成故事" });
		store.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "凛",
			source: "player",
		});
		const nodeId = randomUUID();
		store.appendNode({
			id: nodeId,
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "凛走进雨夜。\n\n「我会找到她。」",
		});
		store.setHead("s1", nodeId);
		const vsStore = visualStageStore(store.extensionDb);
		vsStore.saveCharacterVisualProfiles({
			storyId: "s1",
			profiles: [profile()],
			source: "player",
		});

		const fixture = await createSyntheticMediaMcpFixture();
		onTestFinished(() => fixture.close());
		const policy = resolveMcpPolicy({ serverHost: "127.0.0.1", env: {} });
		const fetchOptions = {
			dnsLookup: async () => [{ address: "93.184.216.34", family: 4 as const }],
		};
		const server = await registerMcpServer(
			store,
			{
				id: "media",
				name: "本地合成媒体服务",
				transport: {
					transport: "streamable-http",
					url: "http://example.invalid/mcp",
				},
				timeoutMs: 3000,
			},
			policy,
			fetchOptions,
		);
		const operationOptions = {
			fetchOptions,
			transportFactory: async () => fixture.clientTransport(),
		};
		await discoverMcpServerTools(store, server.id, policy, operationOptions);
		approveMcpServerTools(store, server.id, [
			"image.generate",
			"speech.synthesize",
		]);
		const ports = createMcpMediaPorts({
			store,
			policy,
			options: operationOptions,
			speechBackend: { serverId: "media", toolName: "speech.synthesize" },
		});

		appendStateDiff(
			store,
			"s1",
			nodeId,
			["character", "凛", "outfit"],
			"湿透的风衣",
		);
		const changed = syncVisualDnaFromLedger(store, "s1", nodeId);
		expect(changed[0]?.profile.defaultOutfit).toBe("湿透的风衣");
		expect(changed[0]?.profile.base).toContain("silver hair");

		const workflow = vsStore.saveImageWorkflow({
			name: "MCP 合成出图",
			provider: "media",
			kind: "mcp",
			payload: { serverId: "media", toolName: "image.generate" },
		});
		const image = vsStore.insertNodeImage({
			storyId: "s1",
			nodeId,
			request: { scene: "雨夜街道", characters: ["凛"] },
			workflowId: workflow.id,
			seed: 7,
		});
		const handler = createIllustrateHandler({
			config: { providers: new Map() },
			mediaDir: join(dir, "images"),
			mediaPort: ports.media,
		});
		await handler({
			store,
			job: {
				id: 1,
				storyId: "s1",
				nodeId: null,
				kind: "illustrate",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: new Date().toISOString(),
				startedAt: new Date().toISOString(),
				finishedAt: null,
			},
		});

		expect(vsStore.getNodeImage(image.id)?.status).toBe("done");
		const blobs = store.extensionDb
			.prepare("SELECT id, mime_type FROM media_blobs")
			.all() as { readonly id: string; readonly mime_type: string }[];
		expect(blobs).toHaveLength(1);
		expect(blobs[0]?.mime_type).toBe("image/png");
		expect(
			store.readMediaBlobContent(blobs[0]?.id ?? "").byteLength,
		).toBeGreaterThan(44);

		const paragraphs = attributeFloorParagraphs(
			store.getNode(nodeId)?.raw ?? "",
			store.listEntities("s1", { kind: "character" }),
		);
		expect(paragraphs).toHaveLength(2);
		const audio = [];
		for (const paragraph of paragraphs) {
			const result = await ports.speech.synthesize({
				text: paragraph.text,
				voice: paragraph.entityId ?? "narrator",
				emotion: paragraph.speakerName,
			});
			audio.push(result);
		}
		expect(audio.map((item) => item.mediaType)).toEqual([
			"audio/wav",
			"audio/wav",
		]);
		expect(audio.every((item) => item.bytes.byteLength > 44)).toBe(true);
		expect(
			listMcpInvocationTraces(store, "media").filter(
				(trace) => trace.operation === "call",
			),
		).toHaveLength(3);
	});
});
