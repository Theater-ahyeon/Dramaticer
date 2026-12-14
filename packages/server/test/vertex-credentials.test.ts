import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-vertex-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("Google Vertex AI 凭证上传与渠道视图脱敏", () => {
	it("支持上传服务账号 JSON、脱敏返回邮箱与项目 ID，并可保存为 google-vertex 渠道", async () => {
		const dir = tempDir();
		const repoRootSandboxAssets = path.join(
			process.cwd(),
			"images",
			"sandbox-assets",
		);
		const repoRootExistedBefore = existsSync(repoRootSandboxAssets);
		const repoRootMtimeBefore = repoRootExistedBefore
			? statSync(repoRootSandboxAssets).mtimeMs
			: 0;
		const channelsPath = path.join(dir, "channels.yaml");
		const envFile = path.join(dir, ".env");
		const server = await startServer({
			dbPath: ":memory:",
			mediaDir: path.join(dir, "media"),
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			channels: { path: channelsPath, envFile, env: {} },
		});
		try {
			const base = server.origin;
			const fakeSa = JSON.stringify({
				type: "service_account",
				project_id: "my-vertex-project",
				private_key_id: "key-1",
				private_key:
					"-----BEGIN PRIVATE KEY-----\nFAKE_KEY_BODY\n-----END PRIVATE KEY-----\n",
				client_email: "runner@my-vertex-project.iam.gserviceaccount.com",
			});

			// 1. 拒绝缺少私钥的伪造 JSON
			const badRes = await fetch(`${base}/api/channels/vertex-credentials`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					channelId: "vertex",
					json: JSON.stringify({ type: "service_account", project_id: "x" }),
				}),
			});
			expect(badRes.status).toBe(400);

			// 2. 合法上传：返回相对路径与脱敏信息，绝不回传 private_key
			const uploadRes = await fetch(`${base}/api/channels/vertex-credentials`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ channelId: "vertex", json: fakeSa }),
			});
			expect(uploadRes.status).toBe(200);
			const uploadedText = await uploadRes.text();
			expect(uploadedText).not.toContain("FAKE_KEY_BODY");
			const uploaded = JSON.parse(uploadedText) as {
				readonly credentialsPath: string;
				readonly projectId: string | null;
				readonly clientEmail: string | null;
				readonly set: boolean;
			};
			expect(uploaded.credentialsPath).toBe("vertex-credentials/vertex.json");
			expect(uploaded.projectId).toBe("my-vertex-project");
			expect(uploaded.clientEmail).toBe(
				"runner@my-vertex-project.iam.gserviceaccount.com",
			);
			expect(uploaded.set).toBe(true);

			// 3. 保存 Vertex 渠道配置并校验 GET /api/channels 视图与 channels.yaml 内容
			const putRes = await fetch(`${base}/api/channels`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					channels: {
						vertex: {
							api: "google-vertex",
							baseUrl: "",
							apiKeyEnv: "",
							requestsPerMinute: 30,
							maxRetries: 2,
							retryBaseDelayMs: 1000,
							timeoutMs: 120000,
							vertexProject: "my-vertex-project",
							vertexLocation: "global",
							vertexCredentialsPath: uploaded.credentialsPath,
						},
					},
					models: {
						"vertex-pro": {
							id: "gemini-2.5-pro",
							contextWindow: 131072,
							maxTokens: 8192,
							reasoning: true,
							enabled: true,
							channels: ["vertex"],
						},
					},
					embeddings: {},
					roles: {
						writer: "vertex-pro",
						settler: "vertex-pro",
						planner: "vertex-pro",
						judge: "vertex-pro",
					},
				}),
			});
			expect(putRes.status).toBe(200);
			const viewText = await putRes.text();
			expect(viewText).not.toContain("FAKE_KEY_BODY");
			const view = JSON.parse(viewText) as {
				readonly channels: readonly {
					readonly id: string;
					readonly vertexProject?: string | null;
					readonly vertexLocation?: string | null;
					readonly vertexCredentialsPath?: string | null;
					readonly vertexCredentialsSet?: boolean;
					readonly vertexCredentialsEmail?: string | null;
				}[];
			};
			const ch = view.channels.find((c) => c.id === "vertex");
			expect(ch?.vertexProject).toBe("my-vertex-project");
			expect(ch?.vertexLocation).toBe("global");
			expect(ch?.vertexCredentialsPath).toBe("vertex-credentials/vertex.json");
			expect(ch?.vertexCredentialsSet).toBe(true);
			expect(ch?.vertexCredentialsEmail).toBe(
				"runner@my-vertex-project.iam.gserviceaccount.com",
			);

			const yamlText = readFileSync(channelsPath, "utf8");
			expect(yamlText).not.toContain("FAKE_KEY_BODY");
			expect(yamlText).toContain("vertexProject: my-vertex-project");

			// 4. POST /api/channels/models 对 google-vertex 返回内置推荐模型列表
			const modelsRes = await fetch(`${base}/api/channels/models`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					api: "google-vertex",
					baseUrl: "https://example.com",
					apiKeyEnv: "",
				}),
			});
			expect(modelsRes.status).toBe(200);
			const modelsPayload = (await modelsRes.json()) as {
				readonly models: readonly string[];
			};
			expect(modelsPayload.models).toContain("gemini-2.5-pro");

			expect(existsSync(path.join(dir, "media", "sandbox-assets"))).toBe(true);
			expect(existsSync(repoRootSandboxAssets)).toBe(repoRootExistedBefore);
			if (repoRootExistedBefore) {
				expect(statSync(repoRootSandboxAssets).mtimeMs).toBe(
					repoRootMtimeBefore,
				);
			}
		} finally {
			await server.close();
		}
	});
});
