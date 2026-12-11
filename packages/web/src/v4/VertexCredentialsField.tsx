import { useRef, useState } from "react";
import { vertexApi } from "../api/vertex-api";
import { errorText } from "./ui";

export const VERTEX_DEFAULT_BASE_URL =
	"https://{location}-aiplatform.googleapis.com";

export const VERTEX_LOCATION_PRESETS: readonly {
	readonly value: string;
	readonly label: string;
}[] = [
	{ value: "global", label: "global（推荐，Gemini 2.5 / 3 全量可用）" },
	{ value: "us-central1", label: "us-central1（美国中部）" },
	{ value: "us-east5", label: "us-east5（美国东部）" },
	{ value: "asia-northeast1", label: "asia-northeast1（东京）" },
	{ value: "asia-southeast1", label: "asia-southeast1（新加坡）" },
	{ value: "europe-west4", label: "europe-west4（荷兰）" },
];

export const VERTEX_RECOMMENDED_MODELS: readonly string[] = [
	"gemini-4-argon",
	"gemini-3.1-pro-preview",
	"gemini-3-flash-preview",
	"gemini-2.5-pro",
	"gemini-2.5-flash",
	"gemini-2.5-flash-lite",
	"gemini-2.0-flash",
];

export function extractVertexJsonPreview(rawJson: string): {
	readonly projectId: string | null;
	readonly clientEmail: string | null;
} | null {
	try {
		const parsed = JSON.parse(rawJson) as Record<string, unknown>;
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return null;
		}
		const projectId =
			typeof parsed.project_id === "string" && parsed.project_id.trim() !== ""
				? parsed.project_id.trim()
				: typeof parsed.quota_project_id === "string" &&
						parsed.quota_project_id.trim() !== ""
					? parsed.quota_project_id.trim()
					: null;
		const clientEmail =
			typeof parsed.client_email === "string" &&
			parsed.client_email.trim() !== ""
				? parsed.client_email.trim()
				: null;
		return { projectId, clientEmail };
	} catch {
		return null;
	}
}

export function VertexCredentialsField({
	channelId,
	project,
	location,
	credentialsPath,
	credentialsSet,
	credentialsEmail,
	busy,
	onChangeProject,
	onChangeLocation,
	onChangeCredentialsPath,
	onUploaded,
}: {
	readonly channelId: string;
	readonly project: string;
	readonly location: string;
	readonly credentialsPath: string;
	readonly credentialsSet?: boolean;
	readonly credentialsEmail?: string | null;
	readonly busy: boolean;
	readonly onChangeProject: (value: string) => void;
	readonly onChangeLocation: (value: string) => void;
	readonly onChangeCredentialsPath: (value: string) => void;
	readonly onUploaded?: (saved: {
		readonly credentialsPath: string;
		readonly projectId: string | null;
		readonly clientEmail: string | null;
	}) => void;
}) {
	const fileRef = useRef<HTMLInputElement | null>(null);
	const [pasteOpen, setPasteOpen] = useState(false);
	const [pasteText, setPasteText] = useState("");
	const [uploading, setUploading] = useState(false);
	const [uploadNotice, setUploadNotice] = useState<string | null>(null);
	const [uploadError, setUploadError] = useState<string | null>(null);
	const [savedEmail, setSavedEmail] = useState<string | null>(null);

	const effectiveChannelId =
		channelId.trim().replace(/[^A-Za-z0-9_-]/g, "") || "vertex";
	const displayEmail = savedEmail ?? credentialsEmail ?? null;
	const isPresetLocation = VERTEX_LOCATION_PRESETS.some(
		(item) => item.value === location,
	);

	const uploadJson = async (rawJson: string) => {
		const trimmed = rawJson.trim();
		if (trimmed.length === 0) {
			setUploadError("请先粘贴或选择服务账号 JSON 凭证文件");
			return;
		}
		setUploading(true);
		setUploadError(null);
		setUploadNotice(null);
		try {
			const saved = await vertexApi.saveVertexCredentials({
				channelId: effectiveChannelId,
				json: trimmed,
			});
			onChangeCredentialsPath(saved.credentialsPath);
			if (saved.projectId !== null && project.trim() === "") {
				onChangeProject(saved.projectId);
			}
			setSavedEmail(saved.clientEmail);
			setPasteText("");
			setPasteOpen(false);
			setUploadNotice(
				saved.clientEmail !== null
					? `已安全保存到本机（${saved.clientEmail}）`
					: `已安全保存到本机（${saved.credentialsPath}）`,
			);
			onUploaded?.(saved);
		} catch (error) {
			setUploadError(errorText(error));
		} finally {
			setUploading(false);
		}
	};

	const onPickFile = async (file: File | null) => {
		if (file === null) return;
		try {
			const text = await file.text();
			await uploadJson(text);
		} catch (error) {
			setUploadError(errorText(error));
		} finally {
			if (fileRef.current !== null) fileRef.current.value = "";
		}
	};

	return (
		<div className="vertex-cred-box" data-testid="vertex-credentials-field">
			<div className="wizard-grid-2">
				<label>
					<span>Google Cloud 项目 ID（Project ID）</span>
					<input
						type="text"
						value={project}
						placeholder="例如 my-gcp-project（上传 JSON 会自动识别）"
						onChange={(event) => onChangeProject(event.target.value)}
						disabled={busy || uploading}
					/>
				</label>
				<label>
					<span>区域（Location）</span>
					<select
						value={isPresetLocation ? location : "__custom__"}
						onChange={(event) => {
							const next = event.target.value;
							onChangeLocation(next === "__custom__" ? "" : next);
						}}
						disabled={busy || uploading}
					>
						{VERTEX_LOCATION_PRESETS.map((item) => (
							<option key={item.value} value={item.value}>
								{item.label}
							</option>
						))}
						<option value="__custom__">自定义区域…</option>
					</select>
				</label>
			</div>
			{!isPresetLocation ? (
				<label>
					<span>自定义区域名称</span>
					<input
						type="text"
						value={location}
						placeholder="例如 us-west1 / asia-east1"
						onChange={(event) => onChangeLocation(event.target.value)}
						disabled={busy || uploading}
					/>
				</label>
			) : null}
			<div className="vertex-cred-actions">
				<input
					ref={fileRef}
					type="file"
					accept=".json,application/json"
					hidden
					onChange={(event) => void onPickFile(event.target.files?.[0] ?? null)}
				/>
				<button
					type="button"
					className="btn sm gold"
					disabled={busy || uploading}
					onClick={() => fileRef.current?.click()}
				>
					{uploading ? "正在保存凭证…" : "上传服务账号 JSON 凭证"}
				</button>
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy || uploading}
					onClick={() => {
						setUploadError(null);
						setPasteOpen((v) => !v);
					}}
				>
					{pasteOpen ? "收起粘贴框" : "粘贴 JSON 凭证"}
				</button>
			</div>
			{pasteOpen ? (
				<div className="vertex-paste-box">
					<textarea
						rows={4}
						className="v4in"
						aria-label="粘贴 Google Cloud 服务账号 JSON"
						placeholder='粘贴从 GCP 控制台下载的完整 JSON（含 "type": "service_account"、"project_id"、"private_key"）'
						value={pasteText}
						onChange={(event) => setPasteText(event.target.value)}
						disabled={busy || uploading}
					/>
					<div className="vertex-cred-actions">
						<button
							type="button"
							className="btn sm gold"
							disabled={busy || uploading || pasteText.trim() === ""}
							onClick={() => void uploadJson(pasteText)}
						>
							校验并保存到本机
						</button>
					</div>
				</div>
			) : null}
			<label>
				<span>凭证文件路径（上传后自动填写；留空则使用本机 ADC）</span>
				<input
					type="text"
					value={credentialsPath}
					placeholder="vertex-credentials/vertex.json 或本地绝对路径"
					onChange={(event) => onChangeCredentialsPath(event.target.value)}
					disabled={busy || uploading}
				/>
			</label>
			{uploadNotice !== null ? (
				<p className="channel-key-note">{uploadNotice}</p>
			) : credentialsSet === true || displayEmail !== null ? (
				<p className="channel-key-note">
					凭证已就绪{displayEmail !== null ? `（${displayEmail}）` : ""}
					；私钥仅保存在本机受保护目录（0600），不会写入 channels.yaml。
				</p>
			) : (
				<p className="channel-key-note">
					支持上传 GCP Service Account JSON、填写本机路径，或留空以使用本机{" "}
					<code>gcloud auth application-default login</code> 凭证。
				</p>
			)}
			{uploadError !== null ? (
				<p className="channel-key-warning" role="alert">
					{uploadError}
				</p>
			) : null}
		</div>
	);
}
