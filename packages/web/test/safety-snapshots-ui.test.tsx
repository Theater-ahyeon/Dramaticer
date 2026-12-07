import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BackupSection } from "../src/v4/BackupSection";

describe("Wave 10A Web：BackupSection 自动安全点面板渲染", () => {
	it("静态渲染包含自动安全点区域与标准中文说明，且不含自创怪词", () => {
		const html = renderToStaticMarkup(<BackupSection />);
		expect(html).toContain('data-testid="safety-snapshots-panel"');
		expect(html).toContain("自动安全点");
		expect(html).toContain("滚动保留最近 3 份");
		expect(html).toContain("暂无自动安全点");
		// 严守 #9 标准中文
		expect(html).not.toContain("重跑记忆");
		expect(html).not.toContain("快速修复");
	});
});
