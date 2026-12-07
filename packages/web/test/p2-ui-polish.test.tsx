import type { DirectionWantItem } from "@dramaticer/core";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ImageZoom } from "../src/components/chat/ImageZoom";
import {
	CanonCompilationSection,
	CanonEntityPages,
} from "../src/v4/CanonCompilationView";
import { WantRow } from "../src/v4/Direction";
import { MemoryStateTab } from "../src/v4/MemoryLedgerTabs";
import {
	ESCAPE_ABORT_OVERLAY_SELECTOR,
	shouldAbortOnEscape,
} from "../src/v4/PlayComposer";
import { VisualProfileList } from "../src/v4/VisualProfileList";
import { WorldsmithChatPane } from "../src/v4/WorldsmithChatPane";
import { WorldsmithSkillTab } from "../src/v4/WorldsmithSkillTab";
import { describeTurnMode } from "../src/v4/director-view";
import { TOAST_UNDO_MS, ToastProvider } from "../src/v4/ui";

function emptyWantFixture(
	overrides: Partial<DirectionWantItem> = {},
): DirectionWantItem {
	return {
		id: "premise:question",
		kind: "premise",
		label: "核心问题",
		text: "",
		detail: null,
		source: "player",
		locked: false,
		done: false,
		volumeId: null,
		deletable: false,
		...overrides,
	};
}

describe("P2 视觉打磨与 GLOSSARY（G7）回归测试", () => {
	it("P2-3：MemoryStateTab 渲染结构化 .situation-list 且去除原始 - 列表符", () => {
		const html = renderToStaticMarkup(
			<MemoryStateTab
				data={{
					notebook: [],
					pages: [],
					situation: {
						text: "此刻局面：\n- 时间地点：雨夜门厅\n- 在场：林雪、旅人",
					},
					state: [],
					secrets: [],
					timeline: [],
					prefs: [],
					rejections: [],
				}}
				focus={null}
				fieldErrorKey={null}
				onWrite={vi.fn()}
				problem={() => null}
			/>,
		);
		expect(html).toContain('class="situation"');
		expect(html).toContain('class="situation-list"');
		expect(html).toContain("时间地点");
		expect(html).toContain("雨夜门厅");
		expect(html).not.toContain("<pre");
		expect(html).not.toContain("- 时间地点");
	});

	it("P2-11：ToastProvider 正常渲染子内容且撤销窗口保持 6000 ms", () => {
		expect(TOAST_UNDO_MS).toBe(6000);
		const html = renderToStaticMarkup(
			<ToastProvider>
				<div data-testid="child">正文区域</div>
			</ToastProvider>,
		);
		expect(html).toContain("正文区域");
	});

	it("P2-14：WantRow 内容为空且未锁定时隐藏锁定按钮，非空时显示", () => {
		const emptyHtml = renderToStaticMarkup(
			<WantRow
				item={emptyWantFixture()}
				busy={false}
				onEdit={vi.fn()}
				onLock={vi.fn()}
				onDelete={vi.fn()}
			/>,
		);
		expect(emptyHtml).not.toContain("锁定");

		const filledHtml = renderToStaticMarkup(
			<WantRow
				item={emptyWantFixture({ text: "寻找失踪的守夜人" })}
				busy={false}
				onEdit={vi.fn()}
				onLock={vi.fn()}
				onDelete={vi.fn()}
			/>,
		);
		expect(filledHtml).toContain("锁定");
	});

	it("G7：原著、视觉档案、创世工坊与追踪视图不泄露英文枚举或旧术语", () => {
		expect(describeTurnMode("fast")).toBe("快速");
		expect(describeTurnMode("plan")).toBe("规划");
		expect(describeTurnMode("deep")).toBe("深度");

		const canonHtml = renderToStaticMarkup(
			<MemoryRouter>
				<CanonCompilationSection
					hasText
					extractionStatus="done"
					compilation={{
						bookId: "b1",
						status: "done",
						model: "m1",
						llmCalls: 3,
						llmTokens: 1200,
						lastError: null,
						startedAt: "2026-12-05T00:00:00Z",
						updatedAt: "2026-12-05T00:00:00Z",
					}}
					compilationStatus="done"
					compiledEntitiesCount={1}
					mainEventsCount={1}
					busy={false}
					includeText={false}
					onIncludeTextChange={vi.fn()}
					onCompile={vi.fn()}
					onExportPackage={vi.fn()}
				/>
				<CanonEntityPages
					entities={[
						{
							bookId: "b1",
							name: "林雪",
							kind: "人物",
							aliases: [],
							lead: "守夜人",
							base: "第1章 林雪是守夜人。",
							baseEntries: [{ chapterOrdinal: 1, text: "林雪是守夜人。" }],
							firstChapterOrdinal: 1,
							lastChapterOrdinal: 1,
						},
					]}
					pages={[]}
					worldIndex={null}
					chapterCount={1}
					previewChapter={1}
					onPreviewChapter={vi.fn()}
					compiled
				/>
			</MemoryRouter>,
		);
		expect(canonHtml).not.toMatch(/token/i);
		expect(canonHtml).not.toContain(">character<");
		expect(canonHtml).toContain(">人物<");

		const profileHtml = renderToStaticMarkup(
			<VisualProfileList
				storyId="s-1"
				profiles={[
					{
						storyId: "s-1",
						character: "林雪",
						source: "model",
						createdAt: "2026-12-05T00:00:00Z",
						updatedAt: "2026-12-05T00:00:00Z",
						profile: {
							character: "林雪",
							base: ["black hair"],
							defaultOutfit: "风衣",
							outfitPath: null,
							negative: [],
							backends: {},
							locked: false,
							lockedFields: [],
							seed: null,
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
						},
					},
				]}
				busy={false}
				run={vi.fn()}
				onReload={vi.fn()}
				onClearFeedback={vi.fn()}
			/>,
		);
		expect(profileHtml).toContain(">自动生成<");
		expect(profileHtml).not.toContain(">model<");

		const emptyDraft = {
			title: "雾港",
			summary: "",
			protagonistKey: null,
			personaId: null,
			personaText: "",
			openingGreeting: "",
			worldAxioms: [],
			entities: [],
			relations: [],
			openThreads: [],
			styleExemplars: [],
			skills: [],
		};

		const wsHtml = renderToStaticMarkup(
			<>
				<WorldsmithChatPane
					session={{
						id: "ws-1",
						title: "雾港",
						status: "idle",
						modelAlias: null,
						thinking: "off",
						finalizedStoryId: null,
						finalizedStoryArchived: false,
						draft: emptyDraft,
						messages: [
							{
								id: "m1",
								role: "assistant",
								text: "已写入法则",
								toolCalls: [
									{
										name: "draft_upsert_world_axiom",
										summary: "写入世界法则",
									},
								],
								createdAt: "2026-12-05T00:00:00Z",
							},
						],
						createdAt: "2026-12-05T00:00:00Z",
						updatedAt: "2026-12-05T00:00:00Z",
					}}
					channels={null}
					stream={{ active: false, text: "", thinking: "", tools: [] }}
					input=""
					modelAlias=""
					thinking="off"
					busy={false}
					isRunning={false}
					chatLogRef={{ current: null }}
					onInputChange={vi.fn()}
					onModelChange={vi.fn()}
					onThinkingChange={vi.fn()}
					onSend={vi.fn()}
					onCancel={vi.fn()}
				/>
				<WorldsmithSkillTab
					draft={{
						...emptyDraft,
						skills: [
							{
								id: "sk1",
								name: "文风",
								description: "",
								audience: "writer",
								bannedWords: [],
								content: "短句",
								enabled: true,
							},
						],
					}}
					disabled={false}
					onChange={vi.fn()}
					makeKey={(p) => p}
				/>
			</>,
		);
		expect(wsHtml).toContain("写入世界法则");
		expect(wsHtml).not.toContain("draft_upsert_world_axiom");
		expect(wsHtml).not.toContain("Markdown");
	});

	it("P2-13：Escape 中断守卫覆盖 ImageZoom（dialog[open]/.image-zoom）与原卡沙箱浮层（.story-sandbox-portal.open）", () => {
		for (const token of [
			".scrim",
			'[role="dialog"]',
			'[role="menu"]',
			"dialog[open]",
			".image-zoom",
			".story-sandbox-portal.open",
			".dockwrap.open",
			".inspector",
			".assistant-drawer:not([hidden])",
			".sel-rewrite-pop",
		]) {
			expect(ESCAPE_ABORT_OVERLAY_SELECTOR).toContain(token);
		}

		const zoomHtml = renderToStaticMarkup(
			<ImageZoom src="/media/test.png" onClose={vi.fn()} />,
		);
		expect(zoomHtml).toContain("<dialog");
		expect(zoomHtml).toContain("open");
		expect(zoomHtml).toContain('class="image-zoom"');

		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				pushMenu: false,
				moreOpen: false,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(true);

		expect(
			shouldAbortOnEscape({
				key: "Enter",
				defaultPrevented: false,
				pushMenu: false,
				moreOpen: false,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(false);

		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: true,
				pushMenu: false,
				moreOpen: false,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(false);

		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				pushMenu: true,
				moreOpen: false,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(false);

		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				pushMenu: false,
				moreOpen: true,
				activeElement: null,
				querySelector: () => null,
			}),
		).toBe(false);

		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				pushMenu: false,
				moreOpen: false,
				activeElement: { isContentEditable: true } as unknown as Element,
				querySelector: () => null,
			}),
		).toBe(false);

		const seenSelectors: string[] = [];
		expect(
			shouldAbortOnEscape({
				key: "Escape",
				defaultPrevented: false,
				pushMenu: false,
				moreOpen: false,
				activeElement: null,
				querySelector: (selector) => {
					seenSelectors.push(selector);
					return selector.includes("dialog[open]") &&
						selector.includes(".image-zoom") &&
						selector.includes(".story-sandbox-portal.open")
						? ({} as Element)
						: null;
				},
			}),
		).toBe(false);
		expect(seenSelectors).toEqual([ESCAPE_ABORT_OVERLAY_SELECTOR]);
	});
});
