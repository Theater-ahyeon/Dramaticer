import { describe, expect, it } from "vitest";
import { buildFloorFrameKey } from "../src/components/chat/FloorFrame";
import { partitionPublicAssetSuggestions } from "../src/sandbox/CardFrontendBanner";
import { buildFloorSandboxDocument } from "../src/sandbox/floor-sandbox";

describe("A1 前端沙箱：离线 Vue 注入、高度握手与公共外链安全分组", () => {
	it("partitionPublicAssetSuggestions 只归集未放行的 media/cdn，并单独隔离 api 联网域名", () => {
		const part = partitionPublicAssetSuggestions(
			[
				{ domain: "example.com", suggestedGroup: "media" },
				{ domain: "example.org", suggestedGroup: "media" },
				{ domain: "cdn.example.invalid", suggestedGroup: "cdn" },
				{ domain: "api.example.invalid", suggestedGroup: "api" },
			],
			{
				media: ["example.org"],
				cdn: [],
				api: [],
			},
		);
		expect(part.pendingMedia).toEqual(["example.com"]);
		expect(part.pendingCdn).toEqual(["cdn.example.invalid"]);
		expect(part.skippedApi).toEqual(["api.example.invalid"]);
		expect(part.pendingPublicCount).toBe(2);
	});

	it("buildFloorSandboxDocument 注入离线 vueJs vendor 并支持 floor:measure 主动测高", () => {
		const html = buildFloorSandboxDocument({
			html: '<div id="app">hi</div>',
			script: null,
			style: null,
			theme: { dataTheme: "light", variables: {} },
			permissions: ["readState"],
			localAssetOrigin: "http://127.0.0.1:4173",
			bootNonce: "0123456789abcdef0123456789abcdef",
			vendorAssets: {
				jqueryJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/jq.js",
				lodashJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/lo.js",
				toastrJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/to.js",
				toastrCss: "/sandbox-assets/0123456789abcdef0123456789abcdef/to.css",
				vueJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/vue.js",
				zodJs: "/sandbox-assets/0123456789abcdef0123456789abcdef/zod.js",
			},
		});
		expect(html).toContain(
			"http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/vue.js",
		);
		expect(html).toContain(
			"http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/zod.js",
		);
		expect(html).toContain("floor:measure");
		expect(html).toContain("scheduleHeights");
	});

	it("buildFloorFrameKey 随放行域名变化而更新，驱动 iframe 与监听重新绑定", () => {
		const before = buildFloorFrameKey("n1", { media: [], cdn: [], api: [] });
		const after = buildFloorFrameKey("n1", {
			media: ["example.com"],
			cdn: ["fonts.googleapis.com"],
			api: [],
		});
		expect(after).not.toBe(before);
	});
});
