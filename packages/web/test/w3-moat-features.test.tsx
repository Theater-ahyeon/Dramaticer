import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { assertStagePanelPayload } from "@dramaticer/core";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AudioBgmStudio,
	type BgmAudioBackend,
	type BgmTrack,
	DEFAULT_MULTI_ENGINE_TTS_CONFIG,
	TTS_ENGINES,
	TTS_ENGINE_DESCRIPTORS,
	createBgmEngine,
} from "../src/features/audio-bgm";
import {
	type AvatarRenderer,
	CompanionStage,
	resolveAvatarRender,
} from "../src/features/companion";
import {
	PanelStudio,
	convertMvuSnapshotToStagePanel,
	evaluateStagePanelPreview,
	validateStagePanelSpec,
} from "../src/features/panel-studio";

afterEach(() => {
	vi.useRealTimers();
});

describe("W3-C Luker Panel Studio + 0-LLM MVU 转换器", () => {
	it("确定性 0-LLM 转换嵌套 MVU 快照为合法 L1 stage-panel 且零脚本/零 HTML", () => {
		const snapshot: Record<string, unknown> = {
			$meta: { version: 2 },
			主角: {
				hp: 82,
				max_hp: 100,
				mp: 45,
				san: 68,
				status: "<script>alert(1)</script>警惕",
				location: "雾港旧灯塔",
				gold: 240,
			},
			林晚: {
				affection: { value: 64, max: 100 },
				mood: "克制",
				note: 'javascript:alert(2) <img src=x onerror="evil()"> 保持距离',
			},
			inventory: ["铜壳怀表", "<b>煤油提灯</b>", "港口通行证"],
			relations: {
				林晚: "旧识",
			},
		};

		const result = convertMvuSnapshotToStagePanel(snapshot, {
			panelId: "fog-harbor",
			title: "雾港状态面板",
		});
		const repeated = convertMvuSnapshotToStagePanel(snapshot, {
			panelId: "fog-harbor",
			title: "雾港状态面板",
		});

		// 确定性：同输入产出逐字节一致
		expect(repeated.panel).toEqual(result.panel);
		// 严格通过 core L1 assertStagePanelPayload 契约校验
		expect(() => assertStagePanelPayload(result.panel)).not.toThrow();

		const allWidgets = result.panel.sections.flatMap((sec) => sec.widgets);
		const statWidgets = allWidgets.filter((w) => w.kind === "stat_bars");
		const kvWidgets = allWidgets.filter((w) => w.kind === "kv_grid");
		const invWidgets = allWidgets.filter((w) => w.kind === "inventory_list");
		const relWidgets = allWidgets.filter((w) => w.kind === "relation_list");

		expect(statWidgets.length).toBeGreaterThanOrEqual(2);
		expect(statWidgets.flatMap((w) => w.bars.map((b) => b.key))).toEqual(
			expect.arrayContaining(["hp", "mp", "san", "affection"]),
		);
		expect(kvWidgets.length).toBeGreaterThanOrEqual(1);
		expect(invWidgets.length).toBe(1);
		expect(relWidgets.length).toBe(1);
		expect(result.stats.sanitizedCount).toBeGreaterThanOrEqual(2);

		const serialized = JSON.stringify(result.plugin);
		expect(serialized).not.toMatch(/<\s*\/?\s*[a-zA-Z][^>]*>/);
		expect(serialized).not.toMatch(/javascript:/i);
		expect(serialized).not.toMatch(/onerror\s*=/i);

		const preview = evaluateStagePanelPreview(result.panel, snapshot);
		const hpBar = preview.sections
			.flatMap((sec) => sec.widgets)
			.flatMap((w) => (w.kind === "stat_bars" ? w.items : []))
			.find((item) => item.key === "hp");
		expect(hpBar?.displayValue).toBe("82 / 100");
	});

	it("validateStagePanelSpec 拒绝含脚本或 HTML 的非法面板", () => {
		const rejected = validateStagePanelSpec({
			panelId: "bad",
			title: "<script>alert(1)</script>",
			sections: [
				{
					id: "s1",
					title: "x",
					widgets: [
						{ id: "w1", kind: "kv_grid", title: "k", source: "ledger" },
					],
				},
			],
		});
		expect(rejected.ok).toBe(false);
	});

	it("PanelStudio SSR 渲染一键 MVU 转换按钮、实时预览与声明式 JSON", () => {
		const html = renderToStaticMarkup(<PanelStudio />);
		expect(html).toContain('data-testid="panel-studio"');
		expect(html).toContain('data-testid="panel-studio-convert-mvu"');
		expect(html).toContain("从 MVU 变量快照一键生成安全面板");
		expect(html).toContain('data-testid="panel-studio-preview"');
		expect(html).toContain("雾港旧灯塔");
		expect(html).not.toMatch(/<script\b/i);
	});
});

describe("W3-C 伴侣视觉舞台与可选 VN 全屏（U7 P2）", () => {
	const sampleCast = [
		{
			characterId: "linwan",
			name: "林晚",
			expression: "serious",
			spriteUrl: "/media/linwan-serious.png",
		},
		{
			characterId: "shenyan",
			name: "沈砚",
			expression: "neutral",
			spriteUrl: null,
		},
	] as const;

	it("hasVisualAssets=false 时渲染伴侣轨但严格隐藏 VN 全屏入口与浮层", () => {
		const html = renderToStaticMarkup(
			<CompanionStage
				sceneTitle="雾港旧码头"
				sceneMood="mystery"
				cast={sampleCast}
				activeSpeakerId="linwan"
				hasVisualAssets={false}
				defaultVnOpen={true}
			/>,
		);
		expect(html).toContain('data-testid="companion-stage"');
		expect(html).toContain('data-testid="companion-mood"');
		expect(html).toContain("悬疑");
		expect(html).toContain('data-speaking="true"');
		expect(html).not.toContain('data-testid="companion-vn-toggle"');
		expect(html).not.toContain('data-testid="companion-vn-overlay"');
	});

	it("hasVisualAssets=true 时显示 VN 全屏触发按钮，开启后渲染全屏舞台与对白框", () => {
		const collapsedHtml = renderToStaticMarkup(
			<CompanionStage
				sceneTitle="灯塔值班室"
				sceneMood="rain"
				backgroundUrl="/media/lighthouse-bg.webp"
				cast={sampleCast}
				activeSpeakerId="linwan"
				hasVisualAssets={true}
				vnOpen={false}
			/>,
		);
		expect(collapsedHtml).toContain('data-testid="companion-vn-toggle"');
		expect(collapsedHtml).not.toContain('data-testid="companion-vn-overlay"');

		const openHtml = renderToStaticMarkup(
			<CompanionStage
				sceneTitle="灯塔值班室"
				sceneMood="rain"
				backgroundUrl="/media/lighthouse-bg.webp"
				cast={sampleCast}
				activeSpeakerId="linwan"
				hasVisualAssets={true}
				vnOpen={true}
				dialogue={{ speaker: "林晚", text: "海雾起得比预报早了半小时。" }}
			/>,
		);
		expect(openHtml).toContain('data-testid="companion-vn-overlay"');
		expect(openHtml).toContain('data-testid="companion-vn-close"');
		expect(openHtml).toContain('data-testid="companion-vn-dialogue"');
		expect(openHtml).toContain("海雾起得比预报早了半小时。");
	});

	it("AvatarRenderer 支持 sprite / placeholder / custom 扩展位并拦截危险 URL", () => {
		const unsafeSprite = resolveAvatarRender({
			characterId: "c1",
			name: "测试角色",
			spriteUrl: "javascript:alert(1)",
		});
		expect(unsafeSprite.descriptor.kind).toBe("placeholder");

		const customRenderer: AvatarRenderer = {
			id: "live2d-stub",
			kind: "custom",
			label: "Live2D 适配位",
			canRender: (a) => a.pose === "live2d",
			resolve: (a) => ({
				kind: "custom",
				src: null,
				alt: a.name,
				monogram: "L",
				expressionLabel: "默认",
				pose: "live2d",
			}),
		};
		const resolved = resolveAvatarRender(
			{ characterId: "c2", name: "星野", pose: "live2d" },
			[customRenderer],
		);
		expect(resolved.descriptor.kind).toBe("custom");
		expect(resolved.renderer.id).toBe("live2d-stub");
	});
});

describe("W3-C 多引擎 TTS 配置与 BGM 引擎", () => {
	const tracks: readonly BgmTrack[] = [
		{ id: "t-calm", title: "平静", url: "/audio/calm.mp3", moodTags: ["calm"] },
		{
			id: "t-mystery",
			title: "迷雾",
			url: "/audio/mystery.mp3",
			moodTags: ["mystery", "rain"],
		},
		{
			id: "t-battle",
			title: "交锋",
			url: "/audio/battle.mp3",
			moodTags: ["tense", "battle"],
		},
	];

	it("createBgmEngine 支持情绪标签匹配、平滑 crossfade 状态迁移、音量限幅与静音/释放", () => {
		vi.useFakeTimers();
		const gains: number[] = [];
		const stopped: string[] = [];
		const sfxCalls: Array<{ url: string; gain: number }> = [];
		let backendDisposed = false;

		const fakeBackend: BgmAudioBackend = {
			startLoop(url, initialGain) {
				gains.push(initialGain);
				return {
					setGain(gain) {
						gains.push(gain);
					},
					pause() {},
					resume() {},
					stop() {
						stopped.push(url);
					},
				};
			},
			playOneShot(url, gain) {
				sfxCalls.push({ url, gain });
			},
			dispose() {
				backendDisposed = true;
			},
		};

		const engine = createBgmEngine({
			initialTracks: tracks,
			bgmVolume: 0.7,
			sfxVolume: 0.8,
			crossfadeMs: 200,
			backend: fakeBackend,
		});

		expect(engine.matchTrackForTone("rain")?.id).toBe("t-mystery");
		expect(engine.matchTrackForTone("雨夜")?.id).toBe("t-mystery");
		expect(engine.matchTrackForTone("激战")?.id).toBe("t-battle");

		// 首次切歌直接进入 playing
		engine.applySceneTone("calm");
		expect(engine.getState().activeTrackId).toBe("t-calm");
		expect(engine.getState().status).toBe("playing");

		// 二次切歌进入 crossfading，并在跨淡完成后落定 playing 且停止旧轨
		engine.applySceneTone("battle");
		expect(engine.getState().status).toBe("crossfading");
		expect(engine.getState().activeTrackId).toBe("t-battle");
		expect(engine.getState().fadingOutTrackId).toBe("t-calm");

		vi.advanceTimersByTime(260);
		expect(engine.getState().status).toBe("playing");
		expect(engine.getState().fadingOutTrackId).toBeNull();
		expect(stopped).toContain("/audio/calm.mp3");

		// 音量限幅与静音控制
		expect(engine.setBgmVolume(1.8)).toBe(1);
		expect(engine.setBgmVolume(-0.4)).toBe(0);
		expect(engine.setBgmVolume(0.5)).toBe(0.5);
		expect(engine.setSfxVolume(Number.NaN)).toBe(0);
		expect(engine.setSfxVolume(0.9)).toBe(0.9);
		expect(engine.playSfx("/sfx/door.mp3")).toBe(true);
		expect(sfxCalls).toHaveLength(1);

		engine.setMuted(true);
		expect(engine.getState().muted).toBe(true);
		expect(gains.at(-1)).toBe(0);
		expect(engine.playSfx("/sfx/muted.mp3")).toBe(false);

		engine.dispose();
		expect(engine.getState().status).toBe("disposed");
		expect(backendDisposed).toBe(true);
	});

	it("AudioBgmStudio SSR 覆盖全部 5 种 TTS 引擎与 BGM 控制台", () => {
		for (const engineId of TTS_ENGINES) {
			const meta = TTS_ENGINE_DESCRIPTORS[engineId];
			const html = renderToStaticMarkup(
				<AudioBgmStudio
					initialTtsConfig={{
						...DEFAULT_MULTI_ENGINE_TTS_CONFIG,
						enabled: true,
						engine: engineId,
						endpoint: meta.defaultEndpoint,
						voiceId: meta.defaultVoiceId,
					}}
				/>,
			);
			expect(html).toContain('data-testid="audio-bgm-studio"');
			expect(html).toContain(`data-testid="tts-engine-${engineId}"`);
			expect(html).toContain(meta.label);
			expect(html).toContain(meta.defaultVoiceId);
			expect(html).toContain('data-testid="tts-test-playback"');
			expect(html).toContain('data-testid="bgm-manager-section"');
		}
	});
});

describe("W3-C CSS 语义令牌与体积门禁", () => {
	const cssFiles = [
		"../src/features/panel-studio/panel-studio.css",
		"../src/features/companion/companion.css",
		"../src/features/audio-bgm/audio-bgm.css",
	] as const;

	it.each(cssFiles)(
		"%s 零 #hex、零 backdrop-filter 且压缩体积 <= 3 KB",
		(relPath) => {
			const css = readFileSync(resolve(import.meta.dirname, relPath), "utf8");
			expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
			expect(css).not.toMatch(/backdrop-filter/);
			const gzKb = gzipSync(css, { level: 9 }).length / 1024;
			expect(gzKb).toBeLessThanOrEqual(3);
		},
	);
});
