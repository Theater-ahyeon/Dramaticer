import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { LlmChannelConfig } from "@dramaticer/core";
import type {
	ChannelUpdateInput,
	VertexCredentialsSavedView,
} from "@dramaticer/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireText,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const VERTEX_CHANNEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const VERTEX_CREDENTIALS_DIR = "vertex-credentials";

export const DEFAULT_VERTEX_MODELS: readonly string[] = [
	"gemini-4-argon",
	"gemini-3.1-pro-preview",
	"gemini-3-flash-preview",
	"gemini-2.5-pro",
	"gemini-2.5-flash",
	"gemini-2.5-flash-lite",
	"gemini-2.0-flash",
];

export interface VertexCredentialMeta {
	readonly exists: boolean;
	readonly clientEmail: string | null;
}

export function validateVertexCredentialsJson(rawJson: string): {
	readonly normalized: string;
	readonly projectId: string | null;
	readonly clientEmail: string | null;
} {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		throw fieldError("json", "凭证内容不是合法的 JSON 文件");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw fieldError("json", "凭证 JSON 顶层必须是对象");
	}
	const rec = parsed as Record<string, unknown>;
	const kind = typeof rec.type === "string" ? rec.type.trim() : "";
	if (kind === "service_account") {
		const email =
			typeof rec.client_email === "string" ? rec.client_email.trim() : "";
		const privateKey =
			typeof rec.private_key === "string" ? rec.private_key.trim() : "";
		if (email.length === 0 || !privateKey.includes("PRIVATE KEY")) {
			throw fieldError(
				"json",
				"服务账号 JSON 缺少有效的 client_email 或 private_key 字段",
			);
		}
		const projectId =
			typeof rec.project_id === "string" && rec.project_id.trim().length > 0
				? rec.project_id.trim()
				: null;
		return {
			normalized: `${JSON.stringify(rec, null, 2)}\n`,
			projectId,
			clientEmail: email,
		};
	}
	if (kind === "authorized_user" || kind === "external_account") {
		const projectId =
			typeof rec.quota_project_id === "string" &&
			rec.quota_project_id.trim().length > 0
				? rec.quota_project_id.trim()
				: typeof rec.project_id === "string" && rec.project_id.trim().length > 0
					? rec.project_id.trim()
					: null;
		return {
			normalized: `${JSON.stringify(rec, null, 2)}\n`,
			projectId,
			clientEmail: null,
		};
	}
	throw fieldError(
		"json",
		"无法识别的 Google Cloud 凭证类型（需为 service_account、authorized_user 或 external_account）",
	);
}

/** 安全探测本地 Vertex 凭证文件状态，仅读取存在性与脱敏邮箱，永不返回私钥。 */
export function inspectVertexCredentialFile(
	resolvedPath: string | undefined,
): VertexCredentialMeta {
	if (resolvedPath === undefined || resolvedPath.trim().length === 0) {
		return { exists: false, clientEmail: null };
	}
	if (!existsSync(resolvedPath)) {
		return { exists: false, clientEmail: null };
	}
	try {
		const raw = readFileSync(resolvedPath, "utf8");
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const email =
			typeof parsed.client_email === "string" &&
			parsed.client_email.trim().length > 0
				? parsed.client_email.trim()
				: null;
		return { exists: true, clientEmail: email };
	} catch {
		return { exists: true, clientEmail: null };
	}
}

export function buildVertexChannelViewFields(
	channel: LlmChannelConfig,
	rawCredPath: string | undefined,
	env: Readonly<Record<string, string | undefined>>,
): {
	readonly vertexProject?: string | null;
	readonly vertexLocation?: string | null;
	readonly vertexCredentialsPath?: string | null;
	readonly vertexCredentialsSet?: boolean;
	readonly vertexCredentialsEmail?: string | null;
} {
	if (channel.api !== "google-vertex") return {};
	const resolvedPath =
		channel.vertexCredentialsPath ?? env.GOOGLE_APPLICATION_CREDENTIALS;
	const meta = inspectVertexCredentialFile(resolvedPath);
	return {
		vertexProject: channel.vertexProject ?? null,
		vertexLocation: channel.vertexLocation ?? null,
		vertexCredentialsPath: rawCredPath ?? channel.vertexCredentialsPath ?? null,
		vertexCredentialsSet: meta.exists,
		vertexCredentialsEmail: meta.clientEmail,
	};
}

export function readOptionalVertexFields(
	raw: Readonly<Record<string, unknown>>,
	pathPrefix: string,
	env: Readonly<Record<string, string | undefined>>,
): Pick<
	ChannelUpdateInput,
	"vertexProject" | "vertexLocation" | "vertexCredentialsPath"
> {
	const readOpt = (key: string): string | undefined => {
		const val = raw[key];
		if (val === undefined || val === null) return undefined;
		if (typeof val !== "string") {
			throw fieldError(
				`${pathPrefix}.${key}`,
				`${pathPrefix}.${key} 必须是字符串`,
			);
		}
		const trimmed = val.trim();
		if (trimmed.length === 0) return undefined;
		for (const match of trimmed.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
			const varName = match[1] as string;
			if (env[varName] === undefined) {
				throw fieldError(
					`${pathPrefix}.${key}`,
					`${pathPrefix}.${key} 引用的环境变量 ${varName} 没有设置`,
				);
			}
		}
		return trimmed;
	};
	const vertexProject = readOpt("vertexProject");
	const vertexLocation = readOpt("vertexLocation");
	const vertexCredentialsPath = readOpt("vertexCredentialsPath");
	return {
		...(vertexProject === undefined ? {} : { vertexProject }),
		...(vertexLocation === undefined ? {} : { vertexLocation }),
		...(vertexCredentialsPath === undefined ? {} : { vertexCredentialsPath }),
	};
}

/**
 * `POST /api/channels/vertex-credentials`：校验并保存 Google Cloud 服务账号 JSON 凭证到本机受保护目录（0600），
 * 仅返回相对路径与脱敏项目/邮箱信息，绝不将私钥写入 channels.yaml 或回传前端。
 */
export async function handleVertexCredentialsUpload(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
): Promise<void> {
	if (options.channelsPath === null) {
		throw new HttpError(
			404,
			"not_found",
			"服务没有配置渠道文件，无法保存 Vertex 凭证",
		);
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["channelId", "json"]);
	const channelId = requireText(body.channelId, "channelId");
	if (!VERTEX_CHANNEL_ID_RE.test(channelId)) {
		throw fieldError(
			"channelId",
			"渠道 ID 只能包含字母、数字、下划线或连字符，且以字母或数字开头",
		);
	}
	const rawJson = requireText(body.json, "json");
	const validated = validateVertexCredentialsJson(rawJson);
	const credDir = path.join(
		path.dirname(options.channelsPath),
		VERTEX_CREDENTIALS_DIR,
	);
	await mkdir(credDir, { recursive: true, mode: 0o700 });
	const fileName = `${channelId}.json`;
	const targetFile = path.join(credDir, fileName);
	await writeFileAtomic(targetFile, validated.normalized, { mode: 0o600 });
	const result: VertexCredentialsSavedView = {
		channelId,
		credentialsPath: `${VERTEX_CREDENTIALS_DIR}/${fileName}`,
		projectId: validated.projectId,
		clientEmail: validated.clientEmail,
		set: true,
	};
	sendJson(res, 200, result);
}
