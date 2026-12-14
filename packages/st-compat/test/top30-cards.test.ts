import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	StoryStore,
	readImportAuditWarnings,
	readStoryPluginScopeState,
	readStorySandboxDomains,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import { readStCardUiConfig } from "../src/st-renderer/config.js";
import { createStCardFloorRenderer } from "../src/st-renderer/renderer.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(HERE, "fixtures", "top30");

function loadTop30Fixtures(): {
	readonly file: string;
	readonly json: string;
}[] {
	return readdirSync(FIXTURES_DIR)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((file) => ({
			file,
			json: readFileSync(join(FIXTURES_DIR, file), "utf8"),
		}));
}

/** 剥离显示层不可见的思维/补丁标签，模拟与前端一致的开场白可见文本基线。 */
function extractVisibleOpeningText(raw: string, renderedHtml?: string): string {
	if (typeof renderedHtml === "string" && renderedHtml.trim().length > 0) {
		return renderedHtml
			.replace(/<style[\s\S]*?<\/style>/gi, " ")
			.replace(/<[^>]+>/g, " ")
			.trim();
	}
	return raw
		.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, "")
		.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
		.replace(/<IMG>[\s\S]*?<\/IMG>/gi, "")
		.replace(/<[^>]+>/g, " ")
		.trim();
}

describe("W1-M2 Top-30 合成 ST 角色卡兼容回归套件（I2 / I10 纯合成离线）", () => {
	it("30 张合成卡全部可导入、完成 Cordis 档位分类，零白屏、零源码泄露且通过率 >= 95% (29/30)", async () => {
		const fixtures = loadTop30Fixtures();
		expect(fixtures).toHaveLength(30);

		const extensions = createStCompatHostExtensions();
		const codec = extensions.content.card;
		expect(codec).toBeDefined();
		if (codec === undefined || codec === null) {
			throw new Error("card codec missing");
		}

		let fullPassCount = 0;
		let blankScreenCount = 0;
		let rawSourceLeakCount = 0;
		const tier3AuditNotices: string[] = [];

		for (const fixture of fixtures) {
			const store = StoryStore.open(":memory:");
			try {
				const story = store.createStory({
					id: `top30-${fixture.file}`,
					title: fixture.file,
				});
				const card = parseCharacterCardJson(fixture.json);
				const handle = codec.parseCard({ format: "json", data: fixture.json });
				const imported = codec.importContent(store, story.id, { card: handle });
				expect(imported.cardName).toBe(card.name);

				const openingRaw = card.firstMessage
					.replace(/\{\{char\}\}/gi, card.name)
					.replace(/\{\{user\}\}/gi, "玩家");
				const openingNode = store.appendNode({
					storyId: story.id,
					parentId: null,
					role: "assistant",
					raw: openingRaw,
				});
				codec.afterImport(store, story.id, handle);

				const uiConfig = readStCardUiConfig(store, story.id);
				const warnings = readImportAuditWarnings(store, story.id);
				const domains = readStorySandboxDomains(store, story.id);

				// Cordis 档位分类与无重导切换校验
				const hasScripts = (uiConfig?.scripts.length ?? 0) > 0;
				const hasMvuTag =
					card.tags.includes("mvu") ||
					imported.lore.inserted + imported.lore.existing > 0;
				const targetProfile =
					hasScripts ||
					uiConfig?.directHtmlEnabled ||
					(uiConfig?.regexes.length ?? 0) > 0
						? hasMvuTag
							? "full-st-verbatim"
							: "native-brain-card-ui"
						: "next-gen-native";
				const switched = updateStoryPluginScope(store, story.id, {
					profileId: targetProfile,
				});
				expect(switched.ok).toBe(true);
				const scopeState = readStoryPluginScopeState(store, story.id);
				expect(scopeState.overrides.profileId).toBe(targetProfile);

				// 渲染校验（0 白屏，0 未转义源码/脚本标签泄露）
				const floorRenderer = uiConfig
					? createStCardFloorRenderer(uiConfig)
					: null;
				const renderResult =
					floorRenderer !== null
						? await floorRenderer.render({
								nodeId: openingNode.id,
								raw: openingNode.raw,
								blocks: [],
								state: {},
							})
						: null;
				const visible = extractVisibleOpeningText(
					openingNode.raw,
					renderResult?.html,
				);
				if (visible.length === 0) blankScreenCount += 1;

				const renderedTarget = renderResult?.html ?? openingNode.raw;
				if (
					/\{\{char\}\}|\{\{user\}\}/i.test(renderedTarget) ||
					(renderResult?.html !== undefined &&
						/<script\b/i.test(renderResult.html))
				) {
					rawSourceLeakCount += 1;
				}

				// 若含 ST Helper 脚本，校验统一生产底座 st-renderer 宿主载荷构建
				if (
					hasScripts &&
					"createHostPayload" in extensions.floorRenderers &&
					typeof extensions.floorRenderers.createHostPayload === "function"
				) {
					const hostPayload = extensions.floorRenderers.createHostPayload(
						store,
						story.id,
						{
							storyId: story.id,
							headNodeId: openingNode.id,
							state: store.getStateSnapshot(openingNode.id).state,
							nativeProjection: {},
							floorsWindow: [
								{
									id: openingNode.id,
									role: openingNode.role,
									raw: openingNode.raw,
								},
							],
							loreEntries: [],
						},
					);
					expect(hostPayload).not.toBeNull();
					expect(hostPayload?.characterName).toBe(card.name);
					expect(hostPayload?.scripts.length).toBeGreaterThanOrEqual(1);
					expect(hostPayload?.bootstrapScript).toContain("ST_HELPER");
				}

				if (card.tags.includes("tier3")) {
					// 超范围卡片必须显式暴露告警与拦截域，而不是静默假绿
					const hasXiaobaixNotice = warnings.some(
						(w) => w.code === "xiaobaix-tasks-not-executed",
					);
					if (hasXiaobaixNotice && domains.detected.includes("example.org")) {
						tier3AuditNotices.push(fixture.file);
					}
				} else {
					fullPassCount += 1;
				}

				// 原文不可变检查（I4）
				expect(store.getNode(openingNode.id)?.raw).toBe(openingRaw);
			} finally {
				store.close();
			}
		}

		expect(blankScreenCount).toBe(0);
		expect(rawSourceLeakCount).toBe(0);
		expect(fullPassCount).toBeGreaterThanOrEqual(29);
		expect(tier3AuditNotices).toEqual(["card-30.json"]);
	});
});
