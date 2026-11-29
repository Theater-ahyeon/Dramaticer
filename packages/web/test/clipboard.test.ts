import { describe, expect, it } from "vitest";
import { copyText } from "../src/v4/clipboard";

// 本机 node 的 navigator 没有 clipboard，正好是局域网用 http 打开时的情形。
describe("复制", () => {
	it("没有 clipboard 接口时说明原因", async () => {
		await expect(copyText("第 1 楼")).rejects.toThrow(
			"复制不可用：当前地址不是 HTTPS 或 localhost",
		);
	});
});
