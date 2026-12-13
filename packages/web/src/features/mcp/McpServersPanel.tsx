import type {
	McpPolicySummaryDto,
	McpServerRecordDto,
	McpTransportKind,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useState } from "react";
import { mcpApi } from "../../api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { NEXT_TESTIDS } from "../../lib/testids";
import { useToast } from "../../lib/toast";
import { McpServerCard } from "./McpServerCard";

/**
 * MCP 工具服务管理面板（Wave 3 按需懒加载分包，D2 零 shell 导入，<= 350 行）。
 */
export function McpServersPanel() {
	const toast = useToast();
	const [servers, setServers] = useState<readonly McpServerRecordDto[]>([]);
	const [policy, setPolicy] = useState<McpPolicySummaryDto | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const [formOpen, setFormOpen] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [transport, setTransport] = useState<McpTransportKind>("stdio");
	const [command, setCommand] = useState("");
	const [argsText, setArgsText] = useState("");
	const [url, setUrl] = useState("");
	const [timeoutMs, setTimeoutMs] = useState("5000");

	const loadServers = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await mcpApi.listServers();
			setServers(res.servers);
			setPolicy(res.policy);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadServers();
	}, [loadServers]);

	const resetForm = () => {
		setEditingId(null);
		setName("");
		setTransport("stdio");
		setCommand("");
		setArgsText("");
		setUrl("");
		setTimeoutMs("5000");
		setFormOpen(false);
	};

	const startEdit = (srv: McpServerRecordDto) => {
		setEditingId(srv.id);
		setName(srv.name);
		setTransport(srv.transport.transport);
		if (srv.transport.transport === "stdio") {
			setCommand(srv.transport.command);
			setArgsText((srv.transport.args ?? []).join(" "));
			setUrl("");
		} else {
			setUrl(srv.transport.url);
			setCommand("");
			setArgsText("");
		}
		setTimeoutMs(String(srv.timeoutMs));
		setFormOpen(true);
	};

	const handleSave = async () => {
		if (busy) return;
		const parsedTimeout = Number(timeoutMs);
		setBusy(true);
		setError(null);
		try {
			const parsedArgs = argsText
				.split(/[\s,]+/)
				.map((s) => s.trim())
				.filter((s) => s.length > 0);
			const res = await mcpApi.registerServer({
				...(editingId ? { id: editingId } : {}),
				name: name.trim(),
				transport:
					transport === "stdio"
						? {
								transport: "stdio",
								command: command.trim(),
								...(parsedArgs.length > 0 ? { args: parsedArgs } : {}),
							}
						: { transport: "streamable-http", url: url.trim() },
				...(Number.isFinite(parsedTimeout) && parsedTimeout > 0
					? { timeoutMs: parsedTimeout }
					: {}),
			});
			setServers((prev) => {
				const exists = prev.some((s) => s.id === res.server.id);
				return exists
					? prev.map((s) => (s.id === res.server.id ? res.server : s))
					: [...prev, res.server];
			});
			toast(
				editingId
					? `已更新 MCP 服务「${res.server.name}」`
					: `已添加 MCP 服务「${res.server.name}」`,
			);
			resetForm();
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleToggleEnabled = async (srv: McpServerRecordDto) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const res = await mcpApi.registerServer({
				id: srv.id,
				name: srv.name,
				transport: srv.transport,
				enabled: !srv.enabled,
				timeoutMs: srv.timeoutMs,
			});
			setServers((prev) =>
				prev.map((s) => (s.id === res.server.id ? res.server : s)),
			);
			toast(
				res.server.enabled
					? `已启用「${res.server.name}」`
					: `已停用「${res.server.name}」`,
			);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleDiscover = async (srv: McpServerRecordDto) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const res = await mcpApi.discoverTools(srv.id);
			setServers((prev) =>
				prev.map((s) => (s.id === res.server.id ? res.server : s)),
			);
			toast(`探测「${srv.name}」成功：发现 ${res.tools.length} 个工具`);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleApproveTools = async (
		srv: McpServerRecordDto,
		tools: readonly string[],
	) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const res = await mcpApi.approveTools(srv.id, { tools, mode: "replace" });
			setServers((prev) =>
				prev.map((s) => (s.id === res.server.id ? res.server : s)),
			);
			toast(`已更新「${srv.name}」工具授权（${res.approvedTools.length} 项）`);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async (srv: McpServerRecordDto) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await mcpApi.deleteServer(srv.id);
			setServers((prev) => prev.filter((s) => s.id !== srv.id));
			toast(`已删除 MCP 服务「${srv.name}」`);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section
			className="next-card next-stack"
			aria-label="MCP 工具服务管理"
			data-testid={NEXT_TESTIDS.mcpPanel}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div>
					<h2 style={{ margin: "0 0 4px" }}>MCP 工具服务管理</h2>
					<p className="next-muted" style={{ margin: 0 }}>
						管理本地 stdio 与远端 HTTP/SSE（streamable-http）MCP
						工具服务器，执行连通探测并显式授权工具。
					</p>
				</div>
				<button
					type="button"
					className="next-btn next-btn-primary"
					data-testid={NEXT_TESTIDS.mcpAddBtn}
					onClick={() => (formOpen ? resetForm() : setFormOpen(true))}
				>
					{formOpen ? "取消编辑" : "新增 MCP 服务"}
				</button>
			</div>

			{policy ? (
				<div className="next-row">
					<span className="next-badge">
						{policy.allowStdio ? "允许本地 stdio" : "仅远端服务"}
					</span>
					<span className="next-badge">
						{policy.requireHttpAllowlist
							? `HTTP 白名单校验（${policy.httpAllowlist.length} 项）`
							: "回环安全模式"}
					</span>
				</div>
			) : null}

			<ErrorNotice error={error} />

			{formOpen ? (
				<div
					className="next-card next-stack"
					style={{ background: "var(--raise)", gap: "8px" }}
				>
					<strong>{editingId ? "编辑 MCP 服务" : "注册新 MCP 服务"}</strong>
					<div className="next-row">
						<input
							type="text"
							className="next-input"
							style={{ flex: 1 }}
							placeholder="服务名称（如：本地资料库）"
							value={name}
							data-testid={NEXT_TESTIDS.mcpNameInput}
							onChange={(e) => setName(e.target.value)}
						/>
						<select
							className="next-select"
							style={{ width: "220px" }}
							aria-label="MCP 传输类型"
							value={transport}
							data-testid={NEXT_TESTIDS.mcpTransportSelect}
							onChange={(e) => setTransport(e.target.value as McpTransportKind)}
						>
							<option value="stdio">本地进程（stdio）</option>
							<option value="streamable-http">远端 HTTP / SSE</option>
						</select>
					</div>
					{transport === "stdio" ? (
						<div className="next-row">
							<input
								type="text"
								className="next-input"
								style={{ flex: 1 }}
								placeholder="命令（如：npx）"
								value={command}
								data-testid={NEXT_TESTIDS.mcpCommandInput}
								onChange={(e) => setCommand(e.target.value)}
							/>
							<input
								type="text"
								className="next-input"
								style={{ flex: 2 }}
								placeholder="参数（空格或逗号分隔）"
								value={argsText}
								data-testid={NEXT_TESTIDS.mcpArgsInput}
								onChange={(e) => setArgsText(e.target.value)}
							/>
						</div>
					) : (
						<input
							type="url"
							className="next-input"
							placeholder="服务 URL（如：https://example.invalid/mcp）"
							value={url}
							data-testid={NEXT_TESTIDS.mcpUrlInput}
							onChange={(e) => setUrl(e.target.value)}
						/>
					)}
					<div className="next-row">
						<label className="next-muted">
							超时预算（ms）
							<input
								type="number"
								className="next-input"
								style={{ width: "140px" }}
								value={timeoutMs}
								data-testid={NEXT_TESTIDS.mcpTimeoutInput}
								onChange={(e) => setTimeoutMs(e.target.value)}
							/>
						</label>
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busy || !name.trim()}
							data-testid={NEXT_TESTIDS.mcpSaveBtn}
							onClick={() => void handleSave()}
						>
							保存配置
						</button>
					</div>
				</div>
			) : null}

			{loading ? (
				<p className="next-muted">正在读取 MCP 服务列表…</p>
			) : servers.length === 0 ? (
				<p className="next-muted">尚未注册任何 MCP 工具服务</p>
			) : (
				servers.map((srv) => (
					<McpServerCard
						key={srv.id}
						server={srv}
						busy={busy}
						onDiscover={(s) => void handleDiscover(s)}
						onToggleEnabled={(s) => void handleToggleEnabled(s)}
						onEdit={startEdit}
						onDelete={(s) => void handleDelete(s)}
						onApproveTools={(s, tools) => void handleApproveTools(s, tools)}
					/>
				))
			)}
		</section>
	);
}
