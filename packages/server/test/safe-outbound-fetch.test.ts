import { describe, expect, it } from "vitest";
import {
	OutboundFetchBlockedError,
	type PinnedOutboundRequest,
	isCloudMetadataHost,
	isCloudMetadataIp,
	isPrivateOrReservedIp,
	safeOutboundFetch,
	validateOutboundUrl,
} from "../src/safe-outbound-fetch.js";

function makeUrl(host: string, path = "/"): string {
	return ["http:", "", host, path.replace(/^\//, "")].join("/");
}

describe("safeOutboundFetch（SSRF / DNS-Rebinding / 元数据阻断）", () => {
	it("无条件阻断 AWS/GCP/Azure/Alibaba 云元数据主机与 IP（即使 allowPrivateNetworks=true）", async () => {
		const metadataHosts = [
			"169.254.169.254",
			"169.254.170.2",
			"[fd00:ec2::254]",
			"[::ffff:169.254.169.254]",
			"metadata.google.internal",
			"metadata.goog",
			"100.100.100.200",
		];
		for (const host of metadataHosts) {
			await expect(
				validateOutboundUrl(makeUrl(host, "/latest/meta-data"), {
					allowPrivateNetworks: true,
				}),
			).rejects.toMatchObject({
				name: "OutboundFetchBlockedError",
				code: "metadata_blocked",
			});
		}
		expect(isCloudMetadataHost("metadata.google.internal")).toBe(true);
		expect(isCloudMetadataIp("169.254.169.254")).toBe(true);
		expect(isCloudMetadataIp("::ffff:169.254.169.254")).toBe(true);
		expect(isCloudMetadataIp("fd00:ec2::254")).toBe(true);
	});

	it("默认阻断私网、回环、链路本地与 IPv6 ULA 地址", async () => {
		const privateIps = [
			"127.0.0.1",
			"10.0.0.8",
			"172.16.4.2",
			"192.168.1.9",
			"100.64.0.1",
			"::1",
			"fc00::1",
			"fe80::1",
			"::ffff:127.0.0.1",
		];
		for (const ip of privateIps) {
			expect(isPrivateOrReservedIp(ip)).toBe(true);
			await expect(
				validateOutboundUrl("https://example.com/hook", {
					dnsLookup: async () => [
						{ address: ip, family: ip.includes(":") ? 6 : 4 },
					],
				}),
			).rejects.toMatchObject({
				name: "OutboundFetchBlockedError",
				code: "private_network_blocked",
			});
		}
	});

	it("DNS-Rebinding 防护：仅查询 DNS 一次并将连接 pin 到首查公网 IP，且拒绝混合返回元数据 IP", async () => {
		let lookupCount = 0;
		const seenRequests: PinnedOutboundRequest[] = [];
		const res = await safeOutboundFetch(
			"https://example.com/v1/mcp",
			{ method: "POST", body: '{"ping":1}' },
			{
				dnsLookup: async () => {
					lookupCount += 1;
					// 模拟攻击者 DNS：第 1 次返回公网 IP，若发生第 2 次查询将重绑定到云元数据
					if (lookupCount === 1) {
						return [{ address: "93.184.216.34", family: 4 }];
					}
					return [{ address: "169.254.169.254", family: 4 }];
				},
				transport: async (req) => {
					seenRequests.push(req);
					return new Response('{"ok":true}', { status: 200 });
				},
			},
		);
		expect(res.status).toBe(200);
		expect(lookupCount).toBe(1);
		expect(seenRequests).toHaveLength(1);
		expect(seenRequests[0]?.pinnedAddress).toBe("93.184.216.34");
		expect(seenRequests[0]?.pinnedFamily).toBe(4);

		// 若单次 DNS 同时返回公网 IP 与元数据 IP，直接整批拒绝
		await expect(
			safeOutboundFetch(
				"https://example.com/v1/mcp",
				{},
				{
					dnsLookup: async () => [
						{ address: "93.184.216.34", family: 4 },
						{ address: "169.254.169.254", family: 4 },
					],
					transport: async () => new Response("should not run"),
				},
			),
		).rejects.toMatchObject({
			code: "metadata_blocked",
			resolvedIp: "169.254.169.254",
		});
	});

	it("重定向逐跳复核：跳转到元数据或回环地址直接阻断，跨源跳转剥离 Authorization/Cookie", async () => {
		let transportCalls = 0;
		await expect(
			safeOutboundFetch(
				"https://example.com/start",
				{},
				{
					dnsLookup: async (host) => {
						if (host === "example.com") {
							return [{ address: "93.184.216.34", family: 4 }];
						}
						return [{ address: "127.0.0.1", family: 4 }];
					},
					transport: async () => {
						transportCalls += 1;
						return new Response(null, {
							status: 302,
							headers: { location: makeUrl("169.254.169.254", "/latest") },
						});
					},
				},
			),
		).rejects.toBeInstanceOf(OutboundFetchBlockedError);
		expect(transportCalls).toBe(1);

		const headersSeen: Record<string, string>[] = [];
		const ok = await safeOutboundFetch(
			"https://example.com/start",
			{ headers: { Authorization: "Bearer secret", Cookie: "sid=1" } },
			{
				dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
				transport: async (req) => {
					headersSeen.push({ ...req.headers });
					if (req.url.hostname === "example.com") {
						return new Response(null, {
							status: 302,
							headers: { location: "https://example.org/final" },
						});
					}
					return new Response("done", { status: 200 });
				},
			},
		);
		expect(ok.status).toBe(200);
		expect(headersSeen[0]?.authorization).toBe("Bearer secret");
		expect(headersSeen[1]?.authorization).toBeUndefined();
		expect(headersSeen[1]?.cookie).toBeUndefined();
	});
});
