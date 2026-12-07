import { describe, expect, it } from "vitest";
import { formatBytes } from "../src/v4/format-bytes";

describe("formatBytes", () => {
	it("按 B / KB / MB 分段格式化字节数", () => {
		expect(formatBytes(0)).toBe("0 B");
		expect(formatBytes(512)).toBe("512 B");
		expect(formatBytes(1023)).toBe("1023 B");
		expect(formatBytes(1024)).toBe("1.0 KB");
		expect(formatBytes(2048)).toBe("2.0 KB");
		expect(formatBytes(1024 * 1024 - 1)).toBe("1024.0 KB");
		expect(formatBytes(1024 * 1024)).toBe("1.00 MB");
		expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.50 MB");
	});
});
