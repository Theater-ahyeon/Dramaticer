import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WRITING_DIAL_SWITCH_META } from "@dramaticer/core";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AssistantConversationList } from "../src/assistant/AssistantConversationList";
import { resolveCandidateCharCount } from "../src/components/chat/FloorSwipeControl";
import { GlobalSettings } from "../src/v4/GlobalSettings";
import { PlayHeader } from "../src/v4/PlayHeader";
import { PUSH_CHOICES } from "../src/v4/push";
import {
	ACCENT_PRESETS,
	DISPLAY_THEME_OPTIONS,
	commitAccent,
	setDisplayTheme,
	setLowPower,
	storedAccent,
	storedDisplayTheme,
	storedLowPower,
} from "../src/v4/stage";

function installMockBrowserEnv() {
	const store = new Map<string, string>();
	const dataset: Record<string, string> = {};
	const listeners = new Map<string, Set<() => void>>();

	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => {
				store.set(key, value);
			},
			removeItem: (key: string) => {
				store.delete(key);
			},
		},
	});
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: {
			documentElement: {
				dataset,
				classList: { add: vi.fn(), remove: vi.fn() },
			},
		},
	});
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: {
			matchMedia: () => ({ matches: false }),
			addEventListener: (type: string, fn: () => void) => {
				const set = listeners.get(type) ?? new Set();
				set.add(fn);
				listeners.set(type, set);
			},
			removeEventListener: (type: string, fn: () => void) => {
				listeners.get(type)?.delete(fn);
			},
			dispatchEvent: (event: Event) => {
				for (const fn of listeners.get(event.type) ?? []) fn();
				return true;
			},
		},
	});
	return { store, dataset };
}

describe("Wave 3A 交互与文案精修回归测试", () => {
	it("核心写作开关与推进文案符合 #9 标准成熟软件中文", () => {
		const titles = WRITING_DIAL_SWITCH_META.map((item) => item.title);
		expect(titles).toEqual(["保持立场", "减少套话"]);
		expect(titles).not.toContain("防媚 User");
		expect(titles).not.toContain("去油腻");
		const advance = PUSH_CHOICES.find((item) => item.value === "advance");
		expect(advance?.hint).toContain("继续推进一段");
		expect(advance?.hint).not.toContain("往下走一步");
	});

	it("GlobalSettings?section=appearance 统一使用 setDisplayTheme，完整暴露 OLED 纯黑、5 个强调色与省电定格动效", () => {
		const { dataset } = installMockBrowserEnv();
		setDisplayTheme("oled");
		commitAccent("indigo");
		setLowPower(true);
		expect(storedDisplayTheme()).toBe("oled");
		expect(storedAccent()).toBe("indigo");
		expect(storedLowPower()).toBe(true);
		expect(dataset.oled).toBe("1");

		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings?section=appearance"]}>
				<GlobalSettings />
			</MemoryRouter>,
		);
		for (const opt of DISPLAY_THEME_OPTIONS) {
			expect(html).toContain(opt.label);
		}
		for (const preset of ACCENT_PRESETS) {
			expect(html).toContain(preset.label);
		}
		expect(html).toContain("省电定格动效");
		expect(html).toContain('aria-checked="true"');
	});

	it("PlayHeader 在 ≤520px 为舞台模式标注收拢类 head-compact-hide，并将分支树收纳进故事菜单", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试故事"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo-model"
					mode="fast"
					recap={null}
					visualStageEnabled={true}
					stageModeOpen={false}
					onToggleStageMode={vi.fn()}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("head-compact-hide");
		expect(html).toContain("舞台模式");
		expect(html).not.toContain('aria-label="打开分支树"');
	});

	it("FloorSwipeControl 字数解析绝不使用截断预览长度，未知时返回 null", () => {
		expect(
			resolveCandidateCharCount({ content: undefined, charCount: undefined }),
		).toBeNull();
		expect(
			resolveCandidateCharCount({ content: undefined, charCount: 420 }),
		).toBe(420);
		expect(
			resolveCandidateCharCount(
				{ content: "完整正文", charCount: 420 },
				undefined,
			),
		).toBe(4);
		expect(
			resolveCandidateCharCount(
				{ content: undefined, charCount: 420 },
				"已加载全文内容",
			),
		).toBe(7);
		expect(
			resolveCandidateCharCount(
				{ content: undefined, charCount: undefined },
				undefined,
				"当前楼层全文",
			),
		).toBe(6);
	});

	it("AssistantConversationList 在搜索 0 命中时渲染空态与清除搜索按钮", () => {
		const html = renderToStaticMarkup(
			<AssistantConversationList
				storyId="s1"
				list={{
					conversations: [],
					activeId: null,
					matches: {},
				}}
				skills={[]}
				query="绝不存在的关键词"
				listLoading={false}
				listError={null}
				busy={false}
				onSearch={vi.fn()}
				onClearSearch={vi.fn()}
				onCreate={vi.fn()}
				onSelect={vi.fn()}
				onRename={vi.fn()}
				onDelete={vi.fn()}
			/>,
		);
		expect(html).toContain("没有匹配的会话");
		expect(html).toContain("清除搜索");
	});

	it("v4.css 为 .story-sandbox-bar 启用 flex-wrap 并在 ≤520px/≤768px 保持响应式菜单规则，且零 backdrop-filter", () => {
		const css = readFileSync(
			resolve(import.meta.dirname, "../src/v4/v4.css"),
			"utf8",
		);
		expect(css).toMatch(/\.story-sandbox-bar\s*\{[^}]*flex-wrap:\s*wrap;/s);
		expect(css).toContain(".head-compact-hide");
		expect(css).toContain(".headmenu-only-md");
		expect(css).toContain(".headmenu-only-sm");
		expect(css).not.toContain("backdrop-filter");
	});
});
