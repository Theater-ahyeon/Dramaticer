import type { IncomingMessage, ServerResponse } from "node:http";
import {
	ImageWorkflowInUseError,
	detectComfyUiSlots,
	importImageWorkflow,
	parseComfyUiWorkflow,
	resolveImageProvider,
	saveNovelAiTemplate,
	visualStageStore,
} from "@dramaticer/media-runtime";
import type {
	ComfyUiSlots,
	ComfyUiWorkflow,
	ImageWorkflowDetectionView,
	ImageWorkflowView,
	ImageWorkflowsView,
} from "@dramaticer/protocol";
import { getRegisteredMcpServer } from "../mcp/registry.js";
import {
	VisualStageHttpError,
	type VisualStageRouteContext,
	assertKnownKeys,
	fieldError,
	loadRouteImagesConfig,
	readObjectBody,
	requireText,
	sendEmpty,
	sendJson,
	toBadRequest,
} from "./routes-common.js";

export function handleImageWorkflows(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): void {
	const view: ImageWorkflowsView = {
		workflows: visualStageStore(ctx.store.extensionDb).listImageWorkflows(),
	};
	sendJson(res, 200, view);
}

export async function handleImageWorkflowDetect(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): Promise<void> {
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["workflow"]);
	let workflow: ComfyUiWorkflow;
	try {
		workflow = parseComfyUiWorkflow(body.workflow, "workflow");
	} catch (error) {
		throw toBadRequest(error, "workflow");
	}
	try {
		const detection: ImageWorkflowDetectionView = detectComfyUiSlots(workflow);
		sendJson(res, 200, detection);
	} catch (error) {
		throw toBadRequest(error, "workflow");
	}
}

export async function handleImageWorkflowImport(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): Promise<void> {
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["name", "workflow", "slots", "provider"]);
	const name = requireText(body.name, "name");
	let providerId: string | undefined;
	if (body.provider !== undefined) {
		providerId = requireText(body.provider, "provider");
	}
	const config = await loadRouteImagesConfig(ctx);
	try {
		resolveImageProvider(config, providerId, "comfyui");
	} catch (error) {
		if (providerId === undefined && config.providers.size === 0) {
			throw new VisualStageHttpError(
				409,
				"conflict",
				error instanceof Error ? error.message : String(error),
			);
		}
		throw toBadRequest(error, "provider");
	}
	if (body.slots === undefined) {
		throw fieldError("slots", "缺少 slots");
	}
	try {
		const saved: ImageWorkflowView = importImageWorkflow(
			ctx.store.extensionDb,
			config,
			{
				name,
				workflow: body.workflow,
				slots: body.slots as ComfyUiSlots,
				provider: providerId,
			},
		);
		sendJson(res, 200, saved);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		if (msg.includes("slots")) throw fieldError("slots", msg);
		throw toBadRequest(error, "workflow");
	}
}

export async function handleNovelAiTemplateSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): Promise<void> {
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["name", "parameters", "provider"]);
	const name = requireText(body.name, "name");
	let providerId: string | undefined;
	if (body.provider !== undefined) {
		providerId = requireText(body.provider, "provider");
	}
	const config = await loadRouteImagesConfig(ctx);
	try {
		resolveImageProvider(config, providerId, "novelai");
	} catch (error) {
		if (providerId === undefined && config.providers.size === 0) {
			throw new VisualStageHttpError(
				409,
				"conflict",
				error instanceof Error ? error.message : String(error),
			);
		}
		throw toBadRequest(error, "provider");
	}
	try {
		const saved: ImageWorkflowView = saveNovelAiTemplate(
			ctx.store.extensionDb,
			config,
			{
				name,
				parameters: body.parameters,
				provider: providerId,
			},
		);
		sendJson(res, 201, saved);
	} catch (error) {
		throw toBadRequest(error, "parameters");
	}
}

export async function handleMcpImageWorkflowSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): Promise<void> {
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["name", "serverId", "toolName"]);
	const name = requireText(body.name, "name");
	const serverId = requireText(body.serverId, "serverId");
	const toolName = requireText(body.toolName, "toolName");
	const server = getRegisteredMcpServer(ctx.store, serverId);
	if (
		server === null ||
		!server.enabled ||
		!server.approvedTools.includes(toolName)
	) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			"MCP 服务器未启用或工具尚未授权",
		);
	}
	try {
		const saved = visualStageStore(ctx.store.extensionDb).saveImageWorkflow({
			kind: "mcp",
			name,
			provider: serverId,
			payload: { serverId, toolName },
		});
		sendJson(res, 201, saved);
	} catch (error) {
		throw toBadRequest(error, "name");
	}
}

export function handleImageWorkflowDelete(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	workflowId: string,
): void {
	const vsStore = visualStageStore(ctx.store.extensionDb);
	if (vsStore.getImageWorkflow(workflowId) === null) {
		throw new VisualStageHttpError(
			404,
			"not_found",
			`图片 workflow 不存在：${workflowId}`,
		);
	}
	try {
		vsStore.deleteImageWorkflow(workflowId);
	} catch (error) {
		if (error instanceof ImageWorkflowInUseError) {
			throw new VisualStageHttpError(409, "conflict", error.message);
		}
		throw error;
	}
	sendEmpty(res, 204);
}
