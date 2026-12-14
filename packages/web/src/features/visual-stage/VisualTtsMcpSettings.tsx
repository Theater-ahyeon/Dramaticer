import type {
	McpServerRecordDto,
	TtsStorySettings,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { mcpApi } from "../../api/mcp-api";

export interface VisualTtsMcpSettingsProps {
	readonly settings: TtsStorySettings;
	readonly onChange: (settings: TtsStorySettings) => void;
	readonly onError: (error: unknown) => void;
}

export function VisualTtsMcpSettings({
	settings,
	onChange,
	onError,
}: VisualTtsMcpSettingsProps) {
	const [servers, setServers] = useState<readonly McpServerRecordDto[]>([]);
	useEffect(() => {
		let active = true;
		void mcpApi
			.listServers()
			.then((result) => {
				if (active)
					setServers(result.servers.filter((server) => server.enabled));
			})
			.catch(onError);
		return () => {
			active = false;
		};
	}, [onError]);

	const selectedServer = servers.find(
		(server) => server.id === settings.mcp?.serverId,
	);
	const approvedTools =
		selectedServer?.discoveredTools.filter((tool) =>
			selectedServer.approvedTools.includes(tool.name),
		) ?? [];

	return (
		<div className="next-stack">
			<label htmlFor="vs-tts-mcp-server">MCP 服务器</label>
			<select
				id="vs-tts-mcp-server"
				name="serverId"
				className="next-select"
				value={settings.mcp?.serverId ?? ""}
				onChange={(event) => {
					const serverId = event.target.value;
					onChange({ ...settings, mcp: { serverId, toolName: "" } });
				}}
			>
				<option value="">请选择服务器</option>
				{servers.map((server) => (
					<option key={server.id} value={server.id}>
						{server.name}
					</option>
				))}
			</select>
			<label htmlFor="vs-tts-mcp-tool">已授权配音工具</label>
			<select
				id="vs-tts-mcp-tool"
				name="toolName"
				className="next-select"
				value={settings.mcp?.toolName ?? ""}
				onChange={(event) => {
					const toolName = event.target.value;
					onChange({
						...settings,
						mcp: { serverId: settings.mcp?.serverId ?? "", toolName },
					});
				}}
			>
				<option value="">请选择工具</option>
				{approvedTools.map((tool) => (
					<option key={tool.name} value={tool.name}>
						{tool.name}
					</option>
				))}
			</select>
		</div>
	);
}
