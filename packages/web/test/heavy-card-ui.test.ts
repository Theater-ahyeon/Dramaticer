import { describe, expect, it } from "vitest";
import { partitionPublicAssetSuggestions } from "../src/sandbox/CardFrontendBanner";
import { parseFloorSandboxMessage } from "../src/sandbox/floor-sandbox";
import {
	rewriteOfflineVendorHtml,
	shouldLoadOfflineTailwind,
} from "../src/sandbox/offline-vendor-rewrite";
import { executeSandboxReadOnlyCrypto } from "../src/sandbox/sandbox-crypto-bridge";
import { extractBlockedDomainHost } from "../src/sandbox/sandbox-diagnostics";
import { computeInlineSlotViewportLayout } from "../src/sandbox/sandbox-floor-slot";
import {
	readStoredSandboxPanelMode,
	writeStoredSandboxPanelMode,
} from "../src/sandbox/story-sandbox-context";
import {
	createSandboxToastForwarder,
	isCardBootStubFloor,
	isRawCardFrontendMarkup,
} from "../src/sandbox/story-sandbox-sync";
import {
	buildChannelsDraft,
	parseChannelsDraft,
} from "../src/v4/channels-form";
import { buildWriterRoleUpdate } from "../src/v4/play-header-model";
import {
	isMachineStageMarkerLine,
	parseBubbleDialogueLine,
	parseSceneMarkerLine,
	splitUnparsedMetaTags,
	stripUnclosedStreamingMeta,
} from "../src/v4/prose-meta";

describe("重型卡片前端防护：回环拦截过滤、只读验签桥与正文派生折叠", () => {
	it("extractBlockedDomainHost 与 partitionPublicAssetSuggestions 自动忽略回环与内网 SSRF 地址", () => {
		expect(
			extractBlockedDomainHost("http://127.0.0.1:18789/packs/manifest.v1.json"),
		).toBeNull();
		expect(
			extractBlockedDomainHost("http://localhost:8000/scripts/ext.js"),
		).toBeNull();
		expect(extractBlockedDomainHost("192.168.1.10:3000")).toBeNull();
		expect(extractBlockedDomainHost("10.0.0.5")).toBeNull();
		expect(extractBlockedDomainHost("sandbox.local")).toBeNull();
		expect(
			extractBlockedDomainHost("https://example.com/bundles/manifest.json"),
		).toBe("example.com");

		const part = partitionPublicAssetSuggestions([
			{ domain: "127.0.0.1:18789", suggestedGroup: "api" },
			{ domain: "192.168.1.2", suggestedGroup: "media" },
			{ domain: "sandbox.local", suggestedGroup: "cdn" },
			{ domain: "example.com", suggestedGroup: "cdn" },
		]);
		expect(part.pendingCdn).toEqual(["example.com"]);
		expect(part.pendingMedia).toEqual([]);
		expect(part.skippedApi).toEqual([]);
	});

	it("只读 WebCrypto 桥支持 SHA-256 摘要与 ECDSA P-256 公钥验签，拒绝非公钥格式", async () => {
		const dataBytes = new TextEncoder().encode("dramaticer-manifest-v1");
		const dataB64 = Buffer.from(dataBytes).toString("base64");

		const parsedMsg = parseFloorSandboxMessage({
			type: "floor:crypto",
			id: 7,
			payload: { op: "digest", algorithm: "SHA-256", dataB64 },
		});
		expect(parsedMsg).toEqual({
			kind: "crypto",
			id: 7,
			payload: { op: "digest", algorithm: "SHA-256", dataB64 },
		});

		const digestB64 = (await executeSandboxReadOnlyCrypto({
			op: "digest",
			algorithm: "SHA-256",
			dataB64,
		})) as string;
		expect(Buffer.from(digestB64, "base64").byteLength).toBe(32);

		const pair = await globalThis.crypto.subtle.generateKey(
			{ name: "ECDSA", namedCurve: "P-256" },
			true,
			["sign", "verify"],
		);
		const spki = await globalThis.crypto.subtle.exportKey(
			"spki",
			pair.publicKey,
		);
		const sig = await globalThis.crypto.subtle.sign(
			{ name: "ECDSA", hash: "SHA-256" },
			pair.privateKey,
			dataBytes,
		);
		const verified = await executeSandboxReadOnlyCrypto({
			op: "verify",
			algorithm: { name: "ECDSA", hash: "SHA-256" },
			keyAlgorithm: { name: "ECDSA", namedCurve: "P-256" },
			format: "spki",
			keyData: Buffer.from(spki).toString("base64"),
			signatureB64: Buffer.from(sig).toString("base64"),
			dataB64,
		});
		expect(verified).toBe(true);

		await expect(
			executeSandboxReadOnlyCrypto({
				op: "verify",
				algorithm: { name: "ECDSA", hash: "SHA-256" },
				keyAlgorithm: { name: "ECDSA", namedCurve: "P-256" },
				format: "pkcs8" as "spki",
				keyData: "",
				signatureB64: "",
				dataB64,
			}),
		).rejects.toThrow(/仅允许导入/);
	});

	it("prose-meta 折叠裸 MVU JSON Patch 围栏与 image### 标记，并自然解析 @bubble 对白行", () => {
		const raw = [
			"阳光斜照进宿舍窗台。",
			"image###sunny dorm morning, two students###",
			"```json",
			'[{"op":"replace","path":"/时间/分钟","value":35}]',
			"```",
			"```json",
			'{"regular":"keep-as-code"}',
			"```",
		].join("\n");
		const slices = splitUnparsedMetaTags(raw, 0);
		expect(slices.some((s) => s.kind === "fold" && s.tag === "JSONPatch")).toBe(
			true,
		);
		expect(
			slices.some((s) => s.kind === "fold" && s.tag === "image_marker"),
		).toBe(true);
		expect(
			slices.some((s) => s.kind === "plain" && s.text.includes("keep-as-code")),
		).toBe(true);

		const streaming =
			'她抬起头。\n```json\n[\n  {"op":"replace","path":"/时间/分钟"';
		expect(stripUnclosedStreamingMeta(streaming).trim()).toBe("她抬起头。");

		const bubble = parseBubbleDialogueLine(
			"@bubble:林知意|紧张|[论坛呢？你看论坛。]|outfit-casual|act-sfw",
		);
		expect(bubble).toEqual({
			speaker: "林知意",
			mood: "紧张",
			dialogue: "论坛呢？你看论坛。",
			dialogueOffsetInLine: 16,
		});

		expect(parseSceneMarkerLine("[igs-scene:天台|傍晚|微风]")).toBe(
			"天台 · 傍晚 · 微风",
		);
		expect(
			parseBubbleDialogueLine("[igs-char:白鹭|微笑|校服|「走吧，快迟到了。」]"),
		).toMatchObject({
			speaker: "白鹭",
			mood: "微笑",
			dialogue: "走吧，快迟到了。",
			kind: "dialogue",
		});
		expect(
			parseBubbleDialogueLine(
				"[igs-thought:沈墨|按住膝盖||（得先跑出这片区域。）]",
			),
		).toMatchObject({
			speaker: "沈墨",
			mood: "按住膝盖",
			dialogue: "得先跑出这片区域。",
			kind: "thought",
		});
		expect(isMachineStageMarkerLine("[igs-img:42]")).toBe(true);
		expect(isMachineStageMarkerLine("<IMG>108</IMG>")).toBe(true);
		expect(isMachineStageMarkerLine("普通正文句子。")).toBe(false);
		const inlineImgSlices = splitUnparsedMetaTags(
			"门开了。<IMG>cg_01</IMG>雨落下来。",
			0,
		);
		expect(inlineImgSlices.some((s) => s.kind === "skip")).toBe(true);
		expect(
			inlineImgSlices
				.filter((s) => s.kind === "plain")
				.map((s) => s.text)
				.join(""),
		).toBe("门开了。雨落下来。");
	});

	it("支持分屏模式持久化、启动占位首楼识别与 Vertex AI 渠道表单往返保真", () => {
		const bag = new Map<string, string>();
		const memStorage = {
			getItem: (k: string) => bag.get(k) ?? null,
			setItem: (k: string, v: string) => {
				bag.set(k, v);
			},
		};
		writeStoredSandboxPanelMode("s-split", "split", memStorage);
		expect(readStoredSandboxPanelMode("s-split", memStorage)).toBe("split");

		expect(
			isCardBootStubFloor(
				"YINQI_BOOT\n如果你看到的是这段文字说明酒馆助手脚本还没有启用",
				1,
				true,
			),
		).toBe(true);
		expect(isCardBootStubFloor("YINQI_BOOT", 1, true, true)).toBe(false);
		expect(isCardBootStubFloor("<捏人233>", 1, true, false)).toBe(false);
		expect(isCardBootStubFloor("【封面】", 1, true, true)).toBe(false);
		expect(isCardBootStubFloor("[DM系统：实体降临]", 1, true, false)).toBe(
			false,
		);
		expect(isCardBootStubFloor("YINQI_BOOT", 2, true)).toBe(false);
		expect(
			isCardBootStubFloor(
				"傍晚的雨下个不停，檐下铜铃轻轻晃动，远处的灯塔刚亮起第一束光。",
				1,
				true,
			),
		).toBe(false);

		expect(
			isRawCardFrontendMarkup(
				`<!DOCTYPE html><html><head><style>${"a{color:red}".repeat(40)}</style></head><body>hi</body></html>`,
			),
		).toBe(true);
		expect(isRawCardFrontendMarkup("雨点打在玻璃窗上，屋里很安静。")).toBe(
			false,
		);

		const toastLog: string[] = [];
		const forwardToast = createSandboxToastForwarder((t) => toastLog.push(t));
		forwardToast({
			level: "success",
			title: "[MVU] Dedicated settings panel updated",
			message: "Open it to review new features",
		});
		expect(toastLog).toEqual([]);
		forwardToast({ level: "info", title: "系统", message: "已保存存档" });
		forwardToast({ level: "info", title: "系统", message: "已保存存档" });
		expect(toastLog).toEqual(["系统 · 已保存存档"]);

		expect(
			parseFloorSandboxMessage({
				type: "floor:toast",
				kind: "success",
				title: "提示",
				message: "操作成功",
				timeOut: 3000,
			}),
		).toEqual({
			kind: "toast",
			level: "success",
			title: "提示",
			message: "操作成功",
			timeOut: 3000,
		});
		expect(
			parseFloorSandboxMessage({
				type: "floor:script-buttons",
				buttons: [
					{ scriptId: "s1", name: "存档" },
					{ scriptId: "s1", name: "存档" },
					{ scriptId: "s1", name: "读档" },
				],
			}),
		).toEqual({
			kind: "script-buttons",
			buttons: [
				{ scriptId: "s1", name: "存档" },
				{ scriptId: "s1", name: "读档" },
			],
		});

		const view = {
			channels: [
				{
					id: "vertex",
					api: "google-vertex" as const,
					baseUrl: "https://example.com",
					apiKeyEnv: null,
					apiKeySet: true,
					requestsPerMinute: 30,
					maxRetries: 2,
					retryBaseDelayMs: 1000,
					timeoutMs: 120000,
					cacheRetention: "short" as const,
					vertexProject: "demo-proj",
					vertexLocation: "global",
					vertexCredentialsPath: "vertex-credentials/vertex.json",
					vertexCredentialsSet: true,
				},
			],
			models: [
				{
					alias: "v-pro",
					id: "gemini-2.5-pro",
					contextWindow: 131072,
					maxTokens: 8192,
					reasoning: true,
					enabled: true,
					channels: ["vertex"],
					probe: null,
					fallback: null,
				},
			],
			embeddings: [],
			roles: {
				writer: "v-pro",
				settler: "v-pro",
				planner: "v-pro",
				judge: "v-pro",
			},
			configuredRoles: { writer: "v-pro" },
			warnings: [],
			reranker: null,
		};
		const draft = buildChannelsDraft(view);
		const parsed = parseChannelsDraft(draft);
		expect(parsed.errors).toEqual([]);
		expect(parsed.update.channels.vertex?.vertexProject).toBe("demo-proj");
		expect(parsed.update.channels.vertex?.vertexLocation).toBe("global");
		expect(parsed.update.channels.vertex?.vertexCredentialsPath).toBe(
			"vertex-credentials/vertex.json",
		);
		const roleSwitched = buildWriterRoleUpdate(view, "v-pro");
		expect(roleSwitched?.channels.vertex?.vertexCredentialsPath).toBe(
			"vertex-credentials/vertex.json",
		);
	});

	it("离线 CDN 改写、楼层挂点几何裁剪与 floor:chat-slot / floor:floating-widgets 消息校验正确工作", () => {
		const proto = "https:" + "//";
		const vendor = {
			jqueryJs: "/sandbox-assets/n1/jquery.js",
			lodashJs: "/sandbox-assets/n1/lodash.js",
			toastrJs: "/sandbox-assets/n1/toastr.js",
			toastrCss: "/sandbox-assets/n1/toastr.css",
			vueJs: "/sandbox-assets/n1/vue.js",
			piniaJs: "/sandbox-assets/n1/pinia.js",
			vueRouterJs: "/sandbox-assets/n1/vue-router.js",
			showdownJs: "/sandbox-assets/n1/showdown.js",
			markedJs: "/sandbox-assets/n1/marked.js",
			tailwindJs: "/sandbox-assets/n1/tailwind.js",
			faCss: "/sandbox-assets/n1/fa.css",
		};
		expect(shouldLoadOfflineTailwind("<div>普通文字</div>", null, [])).toBe(
			false,
		);
		expect(
			shouldLoadOfflineTailwind(
				'<div class="bg-slate-900 text-amber-300 rounded-xl">hi</div>',
				null,
				[],
			),
		).toBe(true);

		const rawHtml = [
			`<script src="${proto}example.com/pinia@3/dist/pinia.iife.prod.js"></script>`,
			`<script src="${proto}example.com/tailwindcss.min.js"></script>`,
			`<link rel="stylesheet" href="${proto}example.com/font-awesome/6.5.0/css/all.min.css">`,
		].join("\n");
		const offlineHtml = rewriteOfflineVendorHtml(
			rawHtml,
			vendor,
			(p) => `http://127.0.0.1:4173${p}`,
			[],
			true,
		);
		expect(offlineHtml).toContain('data-st-vendor-preloaded="true"');
		expect(offlineHtml).toContain('data-st-vendor-key="piniaJs"');
		expect(offlineHtml).toContain('data-st-vendor-key="tailwindJs"');
		expect(offlineHtml).toContain(
			"http://127.0.0.1:4173/sandbox-assets/n1/fa.css",
		);
		expect(offlineHtml).not.toContain("example.com");

		// 已放行 CDN 域名时保留原 FontAwesome 完整字库链接
		const onlineFaHtml = rewriteOfflineVendorHtml(
			`<link rel="stylesheet" href="${proto}example.com/font-awesome/6.5.0/css/all.min.css">`,
			vendor,
			(p) => p,
			["example.com"],
			false,
		);
		expect(onlineFaHtml).toContain("example.com/font-awesome");

		expect(
			parseFloorSandboxMessage({
				type: "floor:chat-slot",
				slots: [
					{ messageId: 0, nodeId: "n-0", height: 540 },
					{ messageId: 0, nodeId: "dup", height: 300 },
					{ messageId: -1, nodeId: "bad", height: 200 },
				],
			}),
		).toEqual({
			kind: "chat-slot",
			slots: [{ messageId: 0, nodeId: "n-0", height: 540 }],
		});

		expect(
			parseFloorSandboxMessage({
				type: "floor:floating-widgets",
				widgets: [
					{ id: "zsd-forum-orb", label: "论坛", badge: "3" },
					{ id: "zsd-forum-orb", label: "重复" },
					{ id: "", label: "空id" },
				],
			}),
		).toEqual({
			kind: "floating-widgets",
			widgets: [{ id: "zsd-forum-orb", label: "论坛", badge: "3" }],
		});

		const clipped = computeInlineSlotViewportLayout(
			{ top: 40, left: 120, width: 720, height: 600, bottom: 640, right: 840 },
			{ top: 80, left: 0, width: 1280, height: 500, bottom: 580, right: 1280 },
		);
		expect(clipped).toEqual({
			visible: true,
			top: 40,
			left: 120,
			width: 720,
			height: 600,
			clipTop: 40,
			clipBottom: 60,
		});
		const offscreen = computeInlineSlotViewportLayout(
			{
				top: -700,
				left: 120,
				width: 720,
				height: 600,
				bottom: -100,
				right: 840,
			},
			{ top: 80, left: 0, width: 1280, height: 500, bottom: 580, right: 1280 },
		);
		expect(offscreen.visible).toBe(false);
	});
});
