import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CreateMessageResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const LORE_URI = "synthetic://lore/beacon";
const LORE_TEXT = "雾港的灯塔由守塔人维护";

/** 离线合成 MCP 服务：每个客户端连接拥有独立服务实例，覆盖四原语。 */
export function createSyntheticMcpFixture(): {
	readonly clientTransport: () => Promise<InMemoryTransport>;
	readonly isConnected: () => boolean;
	readonly close: () => Promise<void>;
} {
	const servers = new Set<McpServer>();

	async function clientTransport(): Promise<InMemoryTransport> {
		const server = new McpServer({
			name: "dramaticer-synthetic-mcp",
			version: "1.0.0",
		});
		servers.add(server);
		server.registerTool(
			"echo_lore",
			{ description: "回显合成设定查询", inputSchema: { query: z.string() } },
			({ query }) => ({
				content: [{ type: "text", text: `echo:${query}` }],
			}),
		);
		server.registerTool(
			"request_sampling",
			{
				description: "从服务端发起 Sampling 请求",
				inputSchema: {
					prompt: z.string(),
					maxTokens: z.number().int().default(16),
				},
			},
			async ({ prompt, maxTokens }) => {
				const result = await server.server.request(
					{
						method: "sampling/createMessage",
						params: {
							messages: [
								{ role: "user", content: { type: "text", text: prompt } },
							],
							maxTokens,
						},
					},
					CreateMessageResultSchema,
				);
				const text =
					"text" in result.content && typeof result.content.text === "string"
						? result.content.text
						: "unsupported sampling content";
				return { content: [{ type: "text", text }] };
			},
		);
		server.registerResource(
			"雾港设定",
			LORE_URI,
			{ mimeType: "text/plain", description: "离线合成世界设定" },
			() => ({
				contents: [{ uri: LORE_URI, mimeType: "text/plain", text: LORE_TEXT }],
			}),
		);
		server.registerPrompt(
			"rewrite_lore",
			{ description: "改写指定设定条目", argsSchema: { topic: z.string() } },
			({ topic }) => ({
				messages: [
					{
						role: "user",
						content: { type: "text", text: `请改写${topic}的设定。` },
					},
				],
			}),
		);
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		await server.connect(serverSide);
		return clientSide;
	}

	return {
		clientTransport,
		isConnected: () => [...servers].some((server) => server.isConnected()),
		close: async () => {
			await Promise.all([...servers].map((server) => server.close()));
			servers.clear();
		},
	};
}
