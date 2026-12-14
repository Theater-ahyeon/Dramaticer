import { dirname, join, resolve } from "node:path";
import { type V1Runtime, createV1Runtime } from "./runtime.js";

const runtimes = new Map<string, V1Runtime>();

export interface DefaultV1RuntimeOptions {
	readonly imagesMediaDir: string;
}

/** 宿主未显式注入 v1 运行时时的进程级单例；同一数据目录只创建一次。 */
export function getDefaultV1Runtime(
	options: DefaultV1RuntimeOptions,
): V1Runtime {
	const dataDir = resolve(
		process.env.DRAMATICER_V1_DATA_DIR ??
			process.env.DRAMATICER_DATA_DIR ??
			join(dirname(options.imagesMediaDir), "v1-platform"),
	);
	const cacheKey = `${dataDir}\u0000${process.env.DRAMATICER_DATABASE_URL ?? ""}`;
	const existing = runtimes.get(cacheKey);
	if (existing !== undefined) return existing;
	const runtime = createV1Runtime({ dataDir });
	runtimes.set(cacheKey, runtime);
	return runtime;
}

/** 优雅停机：关闭并清空所有懒创建的 v1 运行时（含数据库连接池）。 */
export async function closeDefaultV1Runtimes(): Promise<void> {
	const all = [...runtimes.values()];
	runtimes.clear();
	await Promise.all(all.map((runtime) => runtime.close().catch(() => {})));
}
