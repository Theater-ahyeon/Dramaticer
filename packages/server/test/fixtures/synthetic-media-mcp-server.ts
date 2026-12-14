import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nKsAAAAASUVORK5CYII=";
const WAV_BASE64 =
	"UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==";

/** 离线合成 MCP 媒体服务：图片与音频均为固定合法文件头，不访问网络。 */
export function createSyntheticMediaMcpFixture(): {
	readonly clientTransport: () => Promise<InMemoryTransport>;
	readonly close: () => Promise<void>;
} {
	const servers = new Set<McpServer>();
	return {
		async clientTransport() {
			const server = new McpServer({
				name: "synthetic-media",
				version: "1.0.0",
			});
			servers.add(server);
			server.registerTool(
				"image.generate",
				{ inputSchema: { prompt: z.string() } },
				({ prompt }) => ({
					content: [{ type: "image", data: PNG_BASE64, mimeType: "image/png" }],
					structuredContent: {
						dataBase64: PNG_BASE64,
						mediaType: "image/png",
						prompt,
					},
				}),
			);
			server.registerTool(
				"speech.synthesize",
				{
					inputSchema: {
						text: z.string(),
						voice: z.string(),
						emotion: z.string().optional(),
					},
				},
				({ text }) => ({
					content: [{ type: "audio", data: WAV_BASE64, mimeType: "audio/wav" }],
					structuredContent: {
						dataBase64: WAV_BASE64,
						mediaType: "audio/wav",
						text,
					},
				}),
			);
			const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
			await server.connect(serverSide);
			return clientSide;
		},
		async close() {
			await Promise.all([...servers].map((server) => server.close()));
			servers.clear();
		},
	};
}
