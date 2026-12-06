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
export * from "./domains.js";
export * from "./prompt-injections.js";
export * from "./rejections.js";
export * from "./story-sandbox.js";
