import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SANDBOX_BRIDGE_CAPABILITIES } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkSecurityRatchet } from "../../../scripts/check-security-ratchet.mjs";
import {
	ST_HELPER_ALLOWED_FUNCTIONS,
	ST_HELPER_CAPABILITY_MAP,
} from "../src/st-renderer/index.js";
import { buildShimApiExportRuntime } from "../src/st-renderer/shim-st-context.js";

describe("W1-S 安全门禁（R3 / D11 / D13）", () => {
	it("ST_HELPER_ALLOWED_FUNCTIONS 与 ST_HELPER_CAPABILITY_MAP 冻结、无重复且一一映射到合法 SandboxBridgeCapability", () => {
		expect(Object.isFrozen(ST_HELPER_ALLOWED_FUNCTIONS)).toBe(true);
		expect(Object.isFrozen(ST_HELPER_CAPABILITY_MAP)).toBe(true);
		expect(ST_HELPER_ALLOWED_FUNCTIONS.length).toBeGreaterThan(0);
		expect(new Set(ST_HELPER_ALLOWED_FUNCTIONS).size).toBe(
			ST_HELPER_ALLOWED_FUNCTIONS.length,
		);
		const validCaps = new Set<string>(SANDBOX_BRIDGE_CAPABILITIES);
		expect(Object.keys(ST_HELPER_CAPABILITY_MAP).sort()).toEqual(
			[...ST_HELPER_ALLOWED_FUNCTIONS].sort(),
		);
		for (const fn of ST_HELPER_ALLOWED_FUNCTIONS) {
			expect(validCaps.has(ST_HELPER_CAPABILITY_MAP[fn])).toBe(true);
		}
	});

	it("白名单中的每个函数都由卡片 API 实际导出（合成契约覆盖）", () => {
		const runtime = buildShimApiExportRuntime();
		for (const name of ST_HELPER_ALLOWED_FUNCTIONS) {
			expect(runtime).toContain(`\n\t\t${name}:`);
		}
	});

	it("机器门禁确认 L1/L2 边界、L1 无 script、commitGuardedLedgerWrites 调用与全仓零 allow-same-origin", () => {
		const result = checkSecurityRatchet(join(import.meta.dirname, "../../.."));
		expect(result.failures).toEqual([]);
		expect(result.ok).toBe(true);
		expect(result.helperCount).toBe(ST_HELPER_ALLOWED_FUNCTIONS.length);
		expect(result.l1Count).toBe(8);
		expect(result.l2Count).toBe(1);
	});

	it("硬纪律 #2：被检文件或目录缺失时门禁必须判失败，不能静默通过", () => {
		const emptyRoot = mkdtempSync(join(tmpdir(), "dramaticer-sec-missing-"));
		onTestFinished(() =>
			rmSync(emptyRoot, { recursive: true, force: true, maxRetries: 5 }),
		);
		const result = checkSecurityRatchet(emptyRoot);
		expect(result.ok).toBe(false);
		expect(result.failures.length).toBeGreaterThanOrEqual(4);
		expect(result.failures.some((msg: string) => msg.includes("缺失"))).toBe(
			true,
		);
	});
});
