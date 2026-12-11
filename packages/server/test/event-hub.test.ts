import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	ServerConnectedEvent,
	ServerEventPayload,
} from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { ServerEventHub } from "../src/event-hub.js";

class FakeSseResponse extends EventEmitter {
	readonly chunks: string[] = [];
	writableEnded = false;
	destroyed = false;

	writeHead(): this {
		return this;
	}

	write(chunk: string): boolean {
		this.chunks.push(chunk);
		return true;
	}

	end(): this {
		this.writableEnded = true;
		return this;
	}
}

function parseFrames(
	raw: string,
): { readonly event: string; readonly data: ServerEventPayload }[] {
	return raw
		.split("\n\n")
		.map((block) => block.trim())
		.filter((block) => block.length > 0 && !block.startsWith(":"))
		.map((block) => {
			let event = "";
			let data = "";
			for (const line of block.split("\n")) {
				if (line.startsWith("event: ")) event = line.slice(7);
				if (line.startsWith("data: ")) data = line.slice(6);
			}
			return { event, data: JSON.parse(data) as ServerEventPayload };
		});
}

describe("ServerEventHub (X7 bootId/versions & D15 ledger.settled)", () => {
	it("connected 首帧携带 bootId 与版本向量快照，服务重启后 bootId 变更且版本归零", () => {
		const hub1 = new ServerEventHub({ heartbeatMs: 60_000 });
		hub1.publish("story.updated", { storyId: "s1", headRevision: 3 });
		hub1.publish("ledger.settled", {
			storyId: "s1",
			nodeId: "n1",
			memoryRevision: 2,
		});
		hub1.publish("story.updated", { storyId: "s1", headRevision: 4 });

		const req1 = new EventEmitter() as IncomingMessage;
		const res1 = new FakeSseResponse();
		hub1.attach(req1, res1 as unknown as ServerResponse, "s1");

		const frames1 = parseFrames(res1.chunks.join(""));
		expect(frames1).toHaveLength(1);
		const connected1 = frames1[0]?.data as ServerConnectedEvent;
		expect(connected1.kind).toBe("connected");
		expect(connected1.bootId).toBe(hub1.bootId);
		expect(connected1.bootId.length).toBeGreaterThan(0);
		expect(connected1.storyId).toBe("s1");
		expect(connected1.versions).toEqual({
			"story.updated": 2,
			"ledger.settled": 1,
		});
		expect(hub1.getVersions()).toEqual({
			"story.updated": 2,
			"ledger.settled": 1,
		});
		hub1.close();

		// 模拟服务重启：新实例拥有不同的 bootId，且版本向量归零
		const hub2 = new ServerEventHub({ heartbeatMs: 60_000 });
		expect(hub2.bootId).not.toBe(hub1.bootId);
		const req2 = new EventEmitter() as IncomingMessage;
		const res2 = new FakeSseResponse();
		hub2.attach(req2, res2 as unknown as ServerResponse, "s1");

		const frames2 = parseFrames(res2.chunks.join(""));
		const connected2 = frames2[0]?.data as ServerConnectedEvent;
		expect(connected2.bootId).toBe(hub2.bootId);
		expect(connected2.bootId).not.toBe(connected1.bootId);
		expect(connected2.versions).toEqual({});
		hub2.close();
	});

	it("支持自定义 bootId 注入并按 storyId 过滤 ledger.settled 失效信号（不携带引文）", () => {
		const hub = new ServerEventHub({
			bootId: "boot-fixed-1",
			heartbeatMs: 60_000,
		});
		expect(hub.bootId).toBe("boot-fixed-1");

		const req = new EventEmitter() as IncomingMessage;
		const res = new FakeSseResponse();
		hub.attach(req, res as unknown as ServerResponse, "story-a");

		hub.publish("ledger.settled", {
			storyId: "story-b",
			nodeId: "node-b",
			memoryRevision: 9,
		});
		hub.publish("ledger.settled", {
			storyId: "story-a",
			nodeId: "node-a",
			memoryRevision: 4,
		});

		const settledFrames = parseFrames(res.chunks.join("")).filter(
			(frame) => frame.event === "ledger.settled",
		);
		expect(settledFrames).toHaveLength(1);
		expect(settledFrames[0]?.data).toMatchObject({
			kind: "ledger.settled",
			storyId: "story-a",
			nodeId: "node-a",
			memoryRevision: 4,
		});
		expect(settledFrames[0]?.data).not.toHaveProperty("quote");
		expect(settledFrames[0]?.data).not.toHaveProperty("quotes");
		expect(hub.getVersion("ledger.settled")).toBe(2);
		hub.close();
	});
});
