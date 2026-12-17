import { expect, it } from "vitest";
import {
	rejoinPreservedMeta,
	splitPreservedMeta,
} from "../src/lib/floor-edit-prose";
import {
	buildBookmarkExcerpt,
	extractCleanProse,
} from "../src/lib/play-bookmarks";

it("截断的变量块不进入复制或书签，编辑正文时仍可还原尾部", () => {
	for (const tail of [
		"<UpdateVariable>\n<Analysis>内部推演",
		"<jsonpatch>[{",
	]) {
		const raw = `雨停了。\n${tail}`;
		expect(buildBookmarkExcerpt(raw)).toBe("雨停了。");
		expect(extractCleanProse(tail)).toBe("");
		const edited = splitPreservedMeta(raw);
		expect(edited.prose.trim()).toBe("雨停了。");
		expect(rejoinPreservedMeta(edited, "天晴了。")).toContain(tail);
	}
});
