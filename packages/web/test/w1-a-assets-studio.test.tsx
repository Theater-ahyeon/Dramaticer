import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
	CharacterProfileListResponse,
	LoreLibraryListResponse,
	PersonaListResponse,
	QuickReplySetListResponse,
	TextTransformListResponse,
	WritingPresetListResponse,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { type AssetsApi, createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import {
	ASSET_STUDIO_TABS,
	AssetsStudioPage,
	STUDIO_RESOURCE_KEYS,
	StudioDepsContext,
} from "../src/features/studios";
import { createResourceStore } from "../src/lib/resource-store";

function createSeededDeps() {
	const store = createResourceStore({ defaultStaleTimeMs: 60_000 });
	const api: AssetsApi = createAssetsApi(new HttpTransport());

	const profilesPayload: CharacterProfileListResponse = {
		total: 1,
		profiles: [
			{
				id: "prof-1",
				name: "沈砚",
				avatarMediaId: null,
				sourceBlobId: null,
				format: "dramaticer",
				payloadJson: JSON.stringify({
					description: "港务调查员",
					personality: "沉稳",
					scenario: "雾夜码头",
					firstMes: "雨声未歇。",
				}),
				ext: {},
				tags: ["悬疑"],
				folder: "核心",
				favorite: true,
				creatorNotes: "测试角色",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};
	const lorePayload: LoreLibraryListResponse = {
		libraries: [
			{
				id: "lore-1",
				name: "雾港地理志",
				description: "潮汐与建筑",
				entries: [],
				ext: {},
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};
	const presetsPayload: WritingPresetListResponse = {
		presets: [
			{
				id: "preset-1",
				name: "电影感长篇预设",
				isDefault: true,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
				summary: {
					sizeBytes: 512,
					promptCount: 2,
					enabledPromptCount: 2,
					regexCount: 0,
					temperature: 0.75,
					maxTokens: 2048,
				},
			},
		],
	};
	const transformsPayload: TextTransformListResponse = {
		transforms: [
			{
				id: "tr-1",
				name: "隐藏思考块",
				findRegex: "<think>[\\s\\S]*?</think>",
				replaceString: "",
				trimStrings: [],
				placement: ["display"],
				disabled: false,
				displayOnly: true,
				promptOnly: false,
				minDepth: null,
				maxDepth: null,
				macroMode: 0,
				sortOrder: 0,
				ext: {},
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};
	const personasPayload: PersonaListResponse = {
		defaultPersonaId: "per-1",
		personas: [
			{
				id: "per-1",
				name: "旧港来客",
				description: "随身携带怀表的旅人",
				defaultRoleSlot: "主角",
				avatarMediaId: null,
				injectPosition: "before",
				injectDepth: 2,
				injectRole: "system",
				defaultCardId: null,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};
	const quickRepliesPayload: QuickReplySetListResponse = {
		sets: [
			{
				id: "qr-1",
				name: "常用推进集",
				scope: "global",
				scopeId: null,
				description: "快捷推进",
				enabled: true,
				items: [
					{
						id: "qri-1",
						label: "继续描写",
						message: "继续推进当前场景",
						order: 0,
					},
				],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};

	store.seed(STUDIO_RESOURCE_KEYS.profiles, profilesPayload);
	store.seed(STUDIO_RESOURCE_KEYS.loreLibraries, lorePayload);
	store.seed(STUDIO_RESOURCE_KEYS.presets, presetsPayload);
	store.seed(STUDIO_RESOURCE_KEYS.textTransforms, transformsPayload);
	store.seed(STUDIO_RESOURCE_KEYS.personas, personasPayload);
	store.seed(STUDIO_RESOURCE_KEYS.quickReplies, quickRepliesPayload);

	return { api, store };
}

function renderStudioRoute(path: string): string {
	const deps = createSeededDeps();
	return renderToStaticMarkup(
		<StudioDepsContext.Provider value={deps}>
			<MemoryRouter initialEntries={[path]}>
				<Routes>
					<Route path="/assets" element={<AssetsStudioPage />} />
					<Route path="/assets/:tab" element={<AssetsStudioPage />} />
				</Routes>
			</MemoryRouter>
		</StudioDepsContext.Provider>,
	);
}

describe("W1-A 资产库工作室（features/studios）", () => {
	it("完整声明 6 个标签并在 /assets 及各 /assets/:tab 路由下正确渲染", () => {
		expect(ASSET_STUDIO_TABS.map((t) => t.id)).toEqual([
			"profiles",
			"lore",
			"presets",
			"transforms",
			"personas",
			"quick-replies",
		]);

		const profilesHtml = renderStudioRoute("/assets");
		expect(profilesHtml).toContain("资产库");
		expect(profilesHtml).toContain("沈砚");
		expect(profilesHtml).toContain('data-testid="studio-profiles"');

		const loreHtml = renderStudioRoute("/assets/lore");
		expect(loreHtml).toContain("雾港地理志");
		expect(loreHtml).toContain('data-testid="studio-lore"');

		const presetsHtml = renderStudioRoute("/assets/presets");
		expect(presetsHtml).toContain("电影感长篇预设");
		expect(presetsHtml).toContain("默认继承");
		expect(presetsHtml).toContain('data-testid="studio-presets"');

		const transformsHtml = renderStudioRoute("/assets/transforms");
		expect(transformsHtml).toContain("隐藏思考块");
		expect(transformsHtml).toContain('data-testid="transform-preview"');

		const personasHtml = renderStudioRoute("/assets/personas");
		expect(personasHtml).toContain("旧港来客");
		expect(personasHtml).toContain("默认");
		expect(personasHtml).toContain('data-testid="studio-personas"');

		const qrHtml = renderStudioRoute("/assets/quick-replies");
		expect(qrHtml).toContain("常用推进集");
		expect(qrHtml).toContain("全局");
		expect(qrHtml).toContain('data-testid="studio-quick-replies"');
	});

	it("ResourceStore 失效重拉正确刷新工作室缓存条目并通知订阅者", async () => {
		const store = createResourceStore({ defaultStaleTimeMs: 30_000 });
		let callCount = 0;
		const fetcher = vi.fn(async (): Promise<LoreLibraryListResponse> => {
			callCount += 1;
			return {
				libraries: [
					{
						id: `lib-${callCount}`,
						name: `设定库 v${callCount}`,
						description: "",
						entries: [],
						ext: {},
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
			};
		});

		const snapshots: string[] = [];
		const unsub = store.subscribe(STUDIO_RESOURCE_KEYS.loreLibraries, () => {
			const cur = store.getEntry<LoreLibraryListResponse>(
				STUDIO_RESOURCE_KEYS.loreLibraries,
			);
			const first = cur.data?.libraries[0]?.name;
			if (first) snapshots.push(first);
		});

		await store.fetch(STUDIO_RESOURCE_KEYS.loreLibraries, fetcher);
		expect(
			store.getEntry<LoreLibraryListResponse>(
				STUDIO_RESOURCE_KEYS.loreLibraries,
			).data?.libraries[0]?.name,
		).toBe("设定库 v1");

		store.invalidate(STUDIO_RESOURCE_KEYS.loreLibraries, true);
		await new Promise((r) => setTimeout(r, 10));
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(
			store.getEntry<LoreLibraryListResponse>(
				STUDIO_RESOURCE_KEYS.loreLibraries,
			).data?.libraries[0]?.name,
		).toBe("设定库 v2");
		expect(snapshots).toContain("设定库 v1");
		expect(snapshots).toContain("设定库 v2");
		unsub();
	});

	it("守住 D2 与样式硬门禁：零 v4/shell 导入、零 useLoad/dispatchEvent、零硬编码色值", () => {
		const studiosDir = join(
			import.meta.dirname,
			"..",
			"src",
			"features",
			"studios",
		);
		const files = readdirSync(studiosDir);
		expect(files.length).toBeGreaterThanOrEqual(8);
		for (const file of files) {
			const text = readFileSync(join(studiosDir, file), "utf8");
			if (file.endsWith(".css")) {
				expect(text).not.toMatch(/#[0-9a-f]{3,8}\b/i);
				expect(text).not.toContain("backdrop-filter");
				expect(text).toContain("@container");
			} else {
				expect(text).not.toMatch(/from\s+["'][^"']*\/(?:v4|shell)\//);
				expect(text).not.toContain("useLoad");
				expect(text).not.toContain("window.dispatchEvent");
				expect(text).not.toMatch(/#[0-9a-f]{3,8}\b/i);
			}
		}
	});
});
