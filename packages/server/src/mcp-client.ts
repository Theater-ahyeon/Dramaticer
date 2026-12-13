/**
 * 标准 MCP 四原语（Tools / Resources / Prompts / Sampling）客户端与回合桥接统一入口。
 * 基于官方 `@modelcontextprotocol/sdk` 实现，取代手写 JSON-RPC，守牢 I17/I18/D13 安全边界。
 */
export * from "./mcp/index.js";
