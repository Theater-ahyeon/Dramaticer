import { join } from "node:path";
import { LocalObjectStore, type ObjectStore } from "./object-store.js";
import { S3ObjectStore } from "./s3-object-store.js";

/** 按 `DRAMATICER_OBJECT_STORE` 创建对象存储；本地目录为默认值。 */
export function createObjectStoreFromEnv(
	kind: "local" | "s3",
	env: Readonly<Record<string, string | undefined>>,
	dataDir: string,
): ObjectStore {
	if (kind === "s3") {
		const endpoint = env.DRAMATICER_S3_ENDPOINT;
		const bucket = env.DRAMATICER_S3_BUCKET;
		const region = env.DRAMATICER_S3_REGION ?? "us-east-1";
		const accessKeyId = env.DRAMATICER_S3_ACCESS_KEY_ID;
		const secretAccessKey = env.DRAMATICER_S3_SECRET_ACCESS_KEY;
		if (
			endpoint === undefined ||
			bucket === undefined ||
			accessKeyId === undefined ||
			secretAccessKey === undefined
		) {
			throw new Error(
				"S3 对象存储需要 DRAMATICER_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY",
			);
		}
		return new S3ObjectStore({
			endpoint,
			bucket,
			region,
			accessKeyId,
			secretAccessKey,
			...(env.DRAMATICER_S3_SESSION_TOKEN === undefined
				? {}
				: { sessionToken: env.DRAMATICER_S3_SESSION_TOKEN }),
			forcePathStyle: env.DRAMATICER_S3_FORCE_PATH_STYLE !== "false",
		});
	}
	return new LocalObjectStore(
		env.DRAMATICER_OBJECT_DIR ?? join(dataDir, "objects"),
	);
}
