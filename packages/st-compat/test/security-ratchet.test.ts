import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkSecurityRatchet } from "../../../scripts/check-security-ratchet.mjs";
import { ST_HELPER_ALLOWED_FUNCTIONS } from "../src/st-renderer/index.js";
import { buildShimApiExportRuntime } from "../src/st-renderer/shim-st-context.js";

describe("Stage 1A 安全棘轮", () => {
	it("TavernHelper 高频函数清单冻结且不超过 40 项", () => {
		expect(Object.isFrozen(ST_HELPER_ALLOWED_FUNCTIONS)).toBe(true);
		expect(ST_HELPER_ALLOWED_FUNCTIONS.length).toBeLessThanOrEqual(40);
		expect(new Set(ST_HELPER_ALLOWED_FUNCTIONS).size).toBe(
			ST_HELPER_ALLOWED_FUNCTIONS.length,
		);
	});

	it("白名单中的每个函数都由卡片 API 实际导出", () => {
		const runtime = buildShimApiExportRuntime();
		for (const name of ST_HELPER_ALLOWED_FUNCTIONS) {
			expect(runtime).toContain(`\n\t\t${name}:`);
		}
	});

	it("机器检查确认 L1/L2 边界、L1 无 script 与沙箱零同源权限", () => {
		const result = checkSecurityRatchet(join(import.meta.dirname, "../../.."));
		expect(result.failures).toEqual([]);
		expect(result.ok).toBe(true);
		expect(result.helperCount).toBe(ST_HELPER_ALLOWED_FUNCTIONS.length);
		expect(result.l1Count).toBe(8);
		expect(result.l2Count).toBe(1);
	});
});
