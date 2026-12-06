/**
 * 浏览器也能安全引用的沙箱工具：能力白名单、域名扫描与 CSP。
 * 不要在这里导出依赖数据库或 Node 内建模块的模块。
 */
export {
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBridgeCapability,
	assertSandboxBridgeCapabilities,
	assertSandboxBridgeCapability,
	assertSandboxBridgeCapabilityAllowed,
	isHighPrivilegeSandboxCapability,
	isSandboxBridgeCapability,
	resolveSandboxBridgeCapabilities,
} from "../domain/extensions.js";
export {
	SANDBOX_DOMAIN_GROUPS,
	type SandboxCspOptions,
	type SandboxDomainGroup,
	type SandboxDomainGroups,
	assertSandboxDomain,
	buildSandboxContentSecurityPolicy,
	classifySandboxDomainHint,
	isForbiddenSsrfHost,
	isSandboxDomainGroup,
	mergeSandboxDomainHint,
	normalizeSandboxDomains,
	scanSandboxDomains,
	scanSandboxDomainsInTexts,
} from "./domains.js";
