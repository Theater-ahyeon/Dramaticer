import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type AvatarRenderer,
	CompanionStage,
	resolveAvatarRender,
} from "../src/features/companion";

afterEach(() => {
	vi.useRealTimers();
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

describe("W3-C CSS 语义令牌与体积门禁", () => {
	const cssFiles = ["../src/features/companion/companion.css"] as const;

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
