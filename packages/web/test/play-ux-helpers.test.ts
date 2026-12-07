import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildBookmarkExcerpt,
	extractCleanProse,
	loadBookmarks,
	parseFloorJumpQuery,
	removeBookmark,
	toggleBookmark,
	updateBookmarkNote,
} from "../src/v4/play-bookmarks";
import {
	clearStoryDraft,
	loadStoryDraft,
	saveStoryDraft,
} from "../src/v4/play-draft";
import {
	DEFAULT_READING_PREFS,
	resetReadingPrefs,
	setReadingPrefs,
	storedReadingPrefs,
} from "../src/v4/stage";

function createMemoryStorage() {
	const store = new Map<string, string>();
	return {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, String(value));
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => {
			store.clear();
		},
		key: (index: number) => [...store.keys()][index] ?? null,
		get length() {
			return store.size;
		},
	};
}

let dataset: Record<string, string | undefined>;

beforeEach(() => {
	dataset = {};
	const storage = createMemoryStorage();
	vi.stubGlobal("localStorage", storage);
	vi.stubGlobal("document", { documentElement: { dataset } });
	vi.stubGlobal("window", {
		dispatchEvent: () => true,
		addEventListener: () => {},
		removeEventListener: () => {},
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("play-draft 按故事持久化", () => {
	it("按故事分别读写未发送草稿与输入模式，清空后删除键", () => {
		expect(loadStoryDraft("story-a")).toBeNull();
		saveStoryDraft("story-a", {
			text: "林雪推开了门厅的木门。",
			sendKind: "note",
			oocNote: "放慢节奏",
		});
		saveStoryDraft("story-b", {
			text: "雾从码头涌进来。",
			sendKind: "ooc",
			oocNote: "",
		});
		expect(loadStoryDraft("story-a")).toMatchObject({
			text: "林雪推开了门厅的木门。",
			sendKind: "note",
			oocNote: "放慢节奏",
		});
		expect(loadStoryDraft("story-b")).toMatchObject({
			text: "雾从码头涌进来。",
			sendKind: "ooc",
			oocNote: "",
		});

		clearStoryDraft("story-a");
		expect(loadStoryDraft("story-a")).toBeNull();
		expect(loadStoryDraft("story-b")?.text).toBe("雾从码头涌进来。");
	});

	it("空草稿自动清理不留垃圾键", () => {
		saveStoryDraft("story-empty", {
			text: "草稿",
			sendKind: "ic",
			oocNote: "",
		});
		expect(loadStoryDraft("story-empty")).not.toBeNull();
		saveStoryDraft("story-empty", { text: "", sendKind: "ic", oocNote: "" });
		expect(loadStoryDraft("story-empty")).toBeNull();
	});
});

describe("play-bookmarks 书签与纯净正文提取", () => {
	it("从含 ST 元标签的楼层派生纯净正文且不污染摘录", () => {
		const raw = [
			"<analysis>先想一下人物动机</analysis>",
			"夜雨打在窗棂上。",
			"<UpdateVariable>energy=4</UpdateVariable>",
			"<StatusPlaceHolderImpl/>",
			"她回头看了一眼灯火。",
		].join("\n");
		expect(extractCleanProse(raw)).toBe(
			"夜雨打在窗棂上。\n\n她回头看了一眼灯火。",
		);
		expect(buildBookmarkExcerpt(raw, 12)).toBe("夜雨打在窗棂上。 她回头…");
	});

	it("支持收藏、更新备注、移除与再次切换取消", () => {
		const first = toggleBookmark("s1", {
			nodeId: "n1",
			floorNo: 12,
			raw: "海雾在十点整漫过了堤坝。",
		});
		expect(first.added).toBe(true);
		expect(first.bookmarks).toHaveLength(1);
		expect(first.bookmarks[0]?.floorNo).toBe(12);

		const noted = updateBookmarkNote("s1", "n1", "关键转折点");
		expect(noted[0]?.note).toBe("关键转折点");
		expect(loadBookmarks("s1")[0]?.note).toBe("关键转折点");

		const removed = toggleBookmark("s1", {
			nodeId: "n1",
			floorNo: 12,
			raw: "海雾在十点整漫过了堤坝。",
		});
		expect(removed.added).toBe(false);
		expect(loadBookmarks("s1")).toHaveLength(0);

		toggleBookmark("s1", { nodeId: "n2", floorNo: 3, raw: "第三楼" });
		expect(removeBookmark("s1", "n2")).toHaveLength(0);
	});

	it("正确解析跳楼语法与非楼号关键词", () => {
		expect(parseFloorJumpQuery("#12")).toBe(12);
		expect(parseFloorJumpQuery("第 8 楼")).toBe(8);
		expect(parseFloorJumpQuery("42")).toBe(42);
		expect(parseFloorJumpQuery("0")).toBeNull();
		expect(parseFloorJumpQuery("林雪")).toBeNull();
		expect(parseFloorJumpQuery("")).toBeNull();
	});
});

describe("stage 阅读排版设置", () => {
	it("支持读写字号、行距、栏宽、首行缩进与字体并同步 HTML data 属性", () => {
		expect(storedReadingPrefs()).toEqual(DEFAULT_READING_PREFS);
		const updated = setReadingPrefs({
			font: "serif",
			size: "lg",
			leading: "relaxed",
			width: "wide",
			indent: "indent",
		});
		expect(updated).toEqual({
			font: "serif",
			size: "lg",
			leading: "relaxed",
			width: "wide",
			indent: "indent",
		});
		expect(dataset.proseFont).toBe("serif");
		expect(dataset.readSize).toBe("lg");
		expect(dataset.readLh).toBe("relaxed");
		expect(dataset.readW).toBe("wide");
		expect(dataset.readIndent).toBe("indent");

		resetReadingPrefs();
		expect(dataset.proseFont).toBeUndefined();
		expect(dataset.readSize).toBeUndefined();
		expect(dataset.readLh).toBeUndefined();
		expect(dataset.readW).toBeUndefined();
		expect(dataset.readIndent).toBeUndefined();
	});
});
