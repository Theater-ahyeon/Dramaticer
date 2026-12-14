import { describe, expect, it } from "vitest";
import { S3ObjectStore } from "../src/storage/s3-object-store.js";

/**
 * 真实 S3 兼容服务联调（SeaweedFS/MinIO/AWS）：设置
 * DRAMATICER_TEST_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY 后运行。
 */
const endpoint = process.env.DRAMATICER_TEST_S3_ENDPOINT;
const bucket = process.env.DRAMATICER_TEST_S3_BUCKET;
const accessKeyId = process.env.DRAMATICER_TEST_S3_ACCESS_KEY_ID;
const secretAccessKey = process.env.DRAMATICER_TEST_S3_SECRET_ACCESS_KEY;
const configured =
	endpoint !== undefined &&
	bucket !== undefined &&
	accessKeyId !== undefined &&
	secretAccessKey !== undefined;
const suite = configured ? describe : describe.skip;

function store(overrides: { secretAccessKey?: string } = {}): S3ObjectStore {
	return new S3ObjectStore({
		endpoint: endpoint ?? "",
		bucket: bucket ?? "",
		region: process.env.DRAMATICER_TEST_S3_REGION ?? "us-east-1",
		accessKeyId: accessKeyId ?? "",
		secretAccessKey: overrides.secretAccessKey ?? secretAccessKey ?? "",
		forcePathStyle: true,
	});
}

const prefix = `integration/${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
const specialKey = `${prefix}/stories/a b/中文+&<>?.txt`;
const body = Buffer.from("dramaticer-s3-真实联调\n", "utf8");

suite("真实 S3 兼容存储联调", () => {
	it("put/get/head 往返并保留内容与 sha256", async () => {
		const s3 = store();
		const stored = await s3.put(specialKey, body, {
			contentType: "text/plain; charset=utf-8",
			metadata: { owner: "integration" },
		});
		expect(stored.key).toBe(specialKey);
		expect(stored.size).toBe(body.byteLength);

		const fetched = await s3.get(specialKey);
		expect(fetched.equals(body)).toBe(true);

		const head = await s3.head(specialKey);
		expect(head?.size).toBe(body.byteLength);
		expect(head?.sha256).toBe(stored.sha256);
		expect(await s3.head(`${prefix}/missing.txt`)).toBeNull();
	});

	it("list 按前缀分页且不返回其他前缀", async () => {
		const s3 = store();
		for (const name of ["b", "c"]) {
			await s3.put(`${prefix}/list/${name}.txt`, Buffer.from(name));
		}
		const first = await s3.list(`${prefix}/list/`, { limit: 2 });
		expect(first.keys).toHaveLength(2);
		expect(first.keys.every((key) => key.startsWith(`${prefix}/list/`))).toBe(
			true,
		);
		const second =
			first.nextCursor === null
				? { keys: [], nextCursor: null }
				: await s3.list(`${prefix}/list/`, {
						limit: 2,
						cursor: first.nextCursor,
					});
		const all = new Set([...first.keys, ...second.keys]);
		expect(all.size).toBe(2);
		expect([...all].sort()).toEqual([
			`${prefix}/list/b.txt`,
			`${prefix}/list/c.txt`,
		]);
	});

	it("预签名 URL 可直接下载，篡改签名被拒绝", async () => {
		const s3 = store();
		const key = `${prefix}/presigned.txt`;
		await s3.put(key, body);
		const url = await s3.presignGet(key, 300);
		expect(url).toContain("X-Amz-Signature=");

		const response = await fetch(url);
		expect(response.status).toBe(200);
		expect(Buffer.from(await response.arrayBuffer()).equals(body)).toBe(true);

		const tampered = url.replace(
			/X-Amz-Signature=(.)/,
			(_match, char: string) => `X-Amz-Signature=${char === "0" ? "1" : "0"}`,
		);
		const denied = await fetch(tampered);
		expect(denied.status).toBe(403);
	});

	it("缺失对象与错误凭证返回可诊断且不含密钥的错误", async () => {
		const s3 = store();
		await expect(s3.get(`${prefix}/nope.txt`)).rejects.toThrow("对象不存在");

		const wrong = store({ secretAccessKey: "wrong-secret-value" });
		let message = "";
		try {
			await wrong.put(`${prefix}/denied.txt`, body);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toMatch(/S3 PUT .* 失败：403/);
		expect(message).not.toContain("wrong-secret-value");
	});

	it("删除后不可见", async () => {
		const s3 = store();
		const key = `${prefix}/delete-me.txt`;
		await s3.put(key, body);
		expect(await s3.delete(key)).toBe(true);
		await expect(s3.get(key)).rejects.toThrow("对象不存在");
		expect(await s3.delete(key)).toBe(true);
	});
});
