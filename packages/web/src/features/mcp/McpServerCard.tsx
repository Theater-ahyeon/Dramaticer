import type { McpServerRecordDto } from "@dramaticer/protocol";
import { NEXT_TESTIDS } from "../../lib/testids";

export interface McpServerCardProps {
	readonly server: McpServerRecordDto;
	readonly busy: boolean;
	readonly onDiscover: (server: McpServerRecordDto) => void;
	readonly onToggleEnabled: (server: McpServerRecordDto) => void;
	readonly onEdit: (server: McpServerRecordDto) => void;
	readonly onDelete: (server: McpServerRecordDto) => void;
	readonly onApproveTools: (
		server: McpServerRecordDto,
		tools: readonly string[],
	) => void;
}

/** 单个 MCP 服务卡片与工具探测授权列表（D2 零 shell 导入）。 */
export function McpServerCard({
	server: srv,
	busy,
	onDiscover,
	onToggleEnabled,
	onEdit,
	onDelete,
	onApproveTools,
}: McpServerCardProps) {
	const approvedSet = new Set(srv.approvedTools);
	const endpoint =
		srv.transport.transport === "stdio"
			? `${srv.transport.command} ${(srv.transport.args ?? []).join(" ")}`.trim()
			: srv.transport.url;

	return (
		<div
			className="next-card next-stack"
			style={{ padding: "10px", gap: "8px" }}
			data-testid={`${NEXT_TESTIDS.mcpServerPrefix}${srv.id}`}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-row">
					<strong>{srv.name}</strong>
					<span className="next-badge">
						{srv.transport.transport === "stdio" ? "stdio" : "HTTP / SSE"}
					</span>
					<span
						className={
							srv.enabled ? "next-badge next-badge-accent" : "next-badge"
						}
					>
						{srv.enabled ? "已启用" : "已停用"}
					</span>
				</div>
				<div className="next-row">
					<button
						type="button"
						className="next-btn"
						disabled={busy}
						data-testid={`${NEXT_TESTIDS.mcpDiscoverPrefix}${srv.id}`}
						onClick={() => onDiscover(srv)}
					>
						探测工具
					</button>
					<button
						type="button"
						className="next-btn"
						disabled={busy}
						data-testid={`${NEXT_TESTIDS.mcpTogglePrefix}${srv.id}`}
						onClick={() => onToggleEnabled(srv)}
					>
						{srv.enabled ? "停用" : "启用"}
					</button>
					<button
						type="button"
						className="next-btn"
						disabled={busy}
						data-testid={`${NEXT_TESTIDS.mcpEditPrefix}${srv.id}`}
						onClick={() => onEdit(srv)}
					>
						编辑
					</button>
					<button
						type="button"
						className="next-btn next-btn-ghost"
						disabled={busy}
						data-testid={`${NEXT_TESTIDS.mcpDeletePrefix}${srv.id}`}
						onClick={() => onDelete(srv)}
					>
						删除
					</button>
				</div>
			</div>

			<div className="next-muted">
				{endpoint} · 超时 {srv.timeoutMs}ms · 已授权 {srv.approvedTools.length}{" "}
				/ 已发现 {srv.discoveredTools.length}
			</div>

			{srv.discoveredTools.length > 0 ? (
				<div className="next-stack" style={{ gap: "4px" }}>
					<div className="next-row" style={{ justifyContent: "space-between" }}>
						<strong>可用工具列表</strong>
						<button
							type="button"
							className="next-btn"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.mcpApproveAllPrefix}${srv.id}`}
							onClick={() =>
								onApproveTools(
									srv,
									srv.discoveredTools.map((t) => t.name),
								)
							}
						>
							全部授权
						</button>
					</div>
					{srv.discoveredTools.map((tool) => {
						const approved = approvedSet.has(tool.name);
						return (
							<div
								key={tool.name}
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<span>
									<code>{tool.name}</code>{" "}
									{tool.description ? (
										<span className="next-muted">— {tool.description}</span>
									) : null}
								</span>
								<button
									type="button"
									className="next-btn"
									disabled={busy}
									onClick={() => {
										const next = approved
											? srv.approvedTools.filter((t) => t !== tool.name)
											: [...srv.approvedTools, tool.name];
										onApproveTools(srv, next);
									}}
								>
									{approved ? "已授权（撤销）" : "授权"}
								</button>
							</div>
						);
					})}
				</div>
			) : null}
		</div>
	);
}
