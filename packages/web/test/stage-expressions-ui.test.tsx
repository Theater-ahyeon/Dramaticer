import type { StageExpressionsView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	buildStageExpressionsPath,
	createStageExpressionsClient,
} from "../src/api/stage-expressions-api";
import {
	StageExpressionPackSection,
	buildExpressionImportRequest,
	encodeExpressionBytesToBase64,
	expressionEmotionLabel,
} from "../src/v4/StageExpressionPackSection";
import { VisualProfileEditor } from "../src/v4/VisualProfileEditor";

function sampleExpressionsView(): StageExpressionsView {
	return {
		storyId: "s-1",
		totalExpressions: 3,
		characters: [
			{
				characterName: "林晚",
				defaultPortraitUrl:
					"/api/stories/s-1/media/portrait/%E6%9E%97%E6%99%9A",
				expressions: [
					{
						characterName: "林晚",
						emotion: "happy",
						mediaName: "林晚::happy",
						url: "/api/stories/s-1/media/portrait/%E6%9E%97%E6%99%9A%3A%3Ahappy",
						mediaType: "image/png",
						byteSize: 128,
						source: "pack",
						createdAt: "2026-12-07T00:00:00.000Z",
					},
					{
						characterName: "林晚",
						emotion: "angry",
						mediaName: "愤怒",
						url: "/api/stories/s-1/media/portrait/%E6%84%A4%E6%80%92",
						mediaType: "image/webp",
						byteSize: 256,
						source: "charx",
						createdAt: "2026-12-07T00:00:00.000Z",
					},
					{
						characterName: "林晚",
						emotion: "傲娇",
						mediaName: "林晚::傲娇",
						url: "/api/stories/s-1/media/portrait/%E6%9E%97%E6%99%9A%3A%3A%E5%82%B2%E5%A8%87",
						mediaType: "image/png",
						byteSize: 192,
						source: "pack",
						createdAt: "2026-12-07T00:00:00.000Z",
					},
				],
			},
		],
	};
}

describe("视觉舞台表情立绘客户端与前端编辑区", () => {
	it("stage-expressions-api 构造规范路由并发送 GET/POST 请求", async () => {
		const calls: { readonly url: string; readonly method: string }[] = [];
		const client = createStageExpressionsClient({
			baseUrl: "http://127.0.0.1:4173",
			fetch: async (input, init) => {
				calls.push({ url: input, method: init.method ?? "GET" });
				const body =
					init.method === "POST"
						? {
								storyId: "s/1",
								characterName: "林晚",
								imported: [],
								skipped: [],
							}
						: sampleExpressionsView();
				return new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});

		expect(buildStageExpressionsPath("s/1")).toBe(
			"/api/stories/s%2F1/visual-stage/expressions",
		);
		const listed = await client.listStageExpressions("s/1");
		expect(listed.totalExpressions).toBe(3);

		const imported = await client.importStageExpressions("s/1", {
			characterName: "林晚",
			files: [{ fileName: "happy.png", dataBase64: "iVBORw0KGgo=" }],
		});
		expect(imported.characterName).toBe("林晚");
		expect(calls).toEqual([
			{
				url: "http://127.0.0.1:4173/api/stories/s%2F1/visual-stage/expressions",
				method: "GET",
			},
			{
				url: "http://127.0.0.1:4173/api/stories/s%2F1/visual-stage/expressions/import",
				method: "POST",
			},
		]);
	});

	it("VisualProfileEditor 与 StageExpressionPackSection 渲染导入按钮、情绪标签与缩略图预览", () => {
		const emptyHtml = renderToStaticMarkup(
			<StageExpressionPackSection
				storyId="s-1"
				expressionsView={{
					storyId: "s-1",
					characters: [],
					totalExpressions: 0,
				}}
				profileCharacters={["林晚"]}
				busy={false}
				onImported={() => {}}
			/>,
		);
		expect(emptyHtml).toContain("角色表情立绘");
		expect(emptyHtml).toContain("导入表情立绘包");
		expect(emptyHtml).toContain('accept=".zip,application/zip');
		expect(emptyHtml).toContain("multiple");
		expect(emptyHtml).toContain("还没有已保存的表情立绘");

		const populatedHtml = renderToStaticMarkup(
			<VisualProfileEditor
				storyId="s-1"
				initialExpressions={sampleExpressionsView()}
			/>,
		);
		expect(populatedHtml).toContain("导入表情立绘包");
		expect(populatedHtml).toContain("3 张");
		expect(populatedHtml).toContain("3 个情绪");
		expect(populatedHtml).toContain('data-expression-emotion="happy"');
		expect(populatedHtml).toContain("开心");
		expect(populatedHtml).toContain(".charx");
		expect(populatedHtml).toContain("傲娇");
		expect(populatedHtml).toContain('class="stage-portrait"');
		expect(populatedHtml).toContain(
			"/api/stories/s-1/media/portrait/%E6%9E%97%E6%99%9A%3A%3Ahappy",
		);
	});

	it("buildExpressionImportRequest 与标签辅助函数正确区分 ZIP 与多图上传", async () => {
		expect(expressionEmotionLabel("happy")).toBe("开心");
		expect(expressionEmotionLabel("serious")).toBe("严肃");
		expect(expressionEmotionLabel("傲娇")).toBe("傲娇");
		expect(encodeExpressionBytesToBase64(new Uint8Array([0x89, 0x50]))).toBe(
			"iVA=",
		);

		const zipFile = new File(
			[new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
			"pack.zip",
		);
		const imgFile = new File(
			[new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
			"smile.png",
		);
		const zipReq = await buildExpressionImportRequest("林晚", [zipFile]);
		expect(zipReq.zipBase64).toBe("UEsDBA==");
		expect(zipReq.files).toBeUndefined();

		const multiReq = await buildExpressionImportRequest("林晚", [
			zipFile,
			imgFile,
		]);
		expect(multiReq.zipBase64).toBe("UEsDBA==");
		expect(multiReq.files).toEqual([
			{ fileName: "smile.png", dataBase64: "iVBORw==" },
		]);
	});
});
