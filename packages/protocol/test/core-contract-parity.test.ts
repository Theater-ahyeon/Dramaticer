import {
	DEFAULT_BLOCK_TYPES as CORE_DEFAULT_BLOCK_TYPES,
	DEFAULT_STORY_SETTINGS_VALUES as CORE_DEFAULT_STORY_SETTINGS_VALUES,
} from "@dramaticer/core";
import {
	BLOCK_TEMPLATE_CONTENT_TOKEN as CORE_BLOCK_TEMPLATE_CONTENT_TOKEN,
	IMAGE_BLOCK_TEMPLATE as CORE_IMAGE_BLOCK_TEMPLATE,
	OPTION_BLOCK_NAME as CORE_OPTION_BLOCK_NAME,
	parseBlocks as coreParseBlocks,
	splitOptionLines as coreSplitOptionLines,
} from "@dramaticer/core/blocks";
import { formatLocalizedLedgerError as coreFormatLocalizedLedgerError } from "@dramaticer/core/ledger-labels";
import {
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES as CORE_HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	SANDBOX_BRIDGE_CAPABILITIES as CORE_SANDBOX_BRIDGE_CAPABILITIES,
	SANDBOX_DOMAIN_GROUPS as CORE_SANDBOX_DOMAIN_GROUPS,
	assertSandboxBridgeCapabilityAllowed as coreAssertSandboxBridgeCapabilityAllowed,
	buildSandboxContentSecurityPolicy as coreBuildSandboxContentSecurityPolicy,
	classifySandboxDomainHint as coreClassifySandboxDomainHint,
	isForbiddenSsrfHost as coreIsForbiddenSsrfHost,
	isHighPrivilegeSandboxCapability as coreIsHighPrivilegeSandboxCapability,
	resolveSandboxBridgeCapabilities as coreResolveSandboxBridgeCapabilities,
} from "@dramaticer/core/sandbox";
import { describe, expect, it } from "vitest";
import {
	BLOCK_TEMPLATE_CONTENT_TOKEN,
	DEFAULT_BLOCK_TYPES,
	DEFAULT_STORY_SETTINGS_VALUES,
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	IMAGE_BLOCK_TEMPLATE,
	OPTION_BLOCK_NAME,
	SANDBOX_BRIDGE_CAPABILITIES,
	SANDBOX_DOMAIN_GROUPS,
	assertSandboxBridgeCapabilityAllowed,
	buildSandboxContentSecurityPolicy,
	classifySandboxDomainHint,
	formatLocalizedLedgerError,
	isForbiddenSsrfHost,
	isHighPrivilegeSandboxCapability,
	parseBlocks,
	resolveSandboxBridgeCapabilities,
	splitOptionLines,
} from "../src/index.js";

describe("protocol ↔ core pure contract parity", () => {
	it("matches DEFAULT_STORY_SETTINGS_VALUES deeply", () => {
		expect(DEFAULT_STORY_SETTINGS_VALUES).toEqual(
			CORE_DEFAULT_STORY_SETTINGS_VALUES,
		);
	});

	it("matches blocks constants and parseBlocks output", () => {
		expect(BLOCK_TEMPLATE_CONTENT_TOKEN).toBe(
			CORE_BLOCK_TEMPLATE_CONTENT_TOKEN,
		);
		expect(IMAGE_BLOCK_TEMPLATE).toBe(CORE_IMAGE_BLOCK_TEMPLATE);
		expect(OPTION_BLOCK_NAME).toBe(CORE_OPTION_BLOCK_NAME);
		expect(DEFAULT_BLOCK_TYPES).toEqual(CORE_DEFAULT_BLOCK_TYPES);

		const samples = [
			"普通正文<thinking>草稿</thinking>继续<选项>\n甲\n\n乙\n</选项>",
			"未闭合<旁白>前文<悄悄话>内层</悄悄话>",
			"不配对</选项>与<图片>https://example.com/a.png</图片>",
		];
		for (const sample of samples) {
			expect(parseBlocks(sample)).toEqual(coreParseBlocks(sample));
		}
		expect(splitOptionLines(" 甲 \n\n  乙 \n")).toEqual(
			coreSplitOptionLines(" 甲 \n\n  乙 \n"),
		);
	});

	it("matches sandbox policy constants, SSRF checks, hints, and CSP", () => {
		expect(SANDBOX_BRIDGE_CAPABILITIES).toEqual(
			CORE_SANDBOX_BRIDGE_CAPABILITIES,
		);
		expect(HIGH_PRIVILEGE_SANDBOX_CAPABILITIES).toEqual(
			CORE_HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
		);
		expect(SANDBOX_DOMAIN_GROUPS).toEqual(CORE_SANDBOX_DOMAIN_GROUPS);

		for (const cap of [...SANDBOX_BRIDGE_CAPABILITIES, "unknown"]) {
			expect(isHighPrivilegeSandboxCapability(cap)).toBe(
				coreIsHighPrivilegeSandboxCapability(cap),
			);
			expect(
				assertSandboxBridgeCapabilityAllowed(
					cap,
					["readState", "writeState"],
					["writeState"],
				),
			).toEqual(
				coreAssertSandboxBridgeCapabilityAllowed(
					cap,
					["readState", "writeState"],
					["writeState"],
				),
			);
		}
		expect(
			resolveSandboxBridgeCapabilities(
				["readState", "writeState", "sendMessage"],
				["writeState"],
			),
		).toEqual(
			coreResolveSandboxBridgeCapabilities(
				["readState", "writeState", "sendMessage"],
				["writeState"],
			),
		);

		const hosts = [
			"localhost",
			"127.0.0.1",
			"10.0.0.1",
			"192.168.1.10",
			"[::1]",
			"cdn.jsdelivr.net",
			"api.example.com:8443",
		];
		for (const host of hosts) {
			expect(isForbiddenSsrfHost(host)).toBe(coreIsForbiddenSsrfHost(host));
			expect(classifySandboxDomainHint(host)).toBe(
				coreClassifySandboxDomainHint(host),
			);
		}

		const cspInput = {
			media: ["img.example.com"],
			cdn: ["fonts.googleapis.com", "cdn.jsdelivr.net"],
			api: ["api.example.com:8443"],
			localAssetOrigin: "http://127.0.0.1:8787",
			bootNonce: "0123456789abcdef0123456789abcdef",
			allowDynamicEval: true,
		};
		expect(buildSandboxContentSecurityPolicy(cspInput)).toBe(
			coreBuildSandboxContentSecurityPolicy(cspInput),
		);
	});

	it("matches formatLocalizedLedgerError output", () => {
		const samples = [
			'台账路径 character."林清雪".tier 无效：tier 只能是 lead、minor',
			'台账路径 clue."暗门".status 无效：status 只能是 open、progress、fulfilled',
			"affectionInner / affectionOuter / turningPoint 冲突",
		];
		for (const sample of samples) {
			expect(formatLocalizedLedgerError(sample)).toBe(
				coreFormatLocalizedLedgerError(sample),
			);
		}
	});
});
