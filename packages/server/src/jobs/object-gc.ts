import {
	StoryStore,
	deleteObjectRef,
	listOrphanObjectRefs,
} from "@dramaticer/core";
import type { Telemetry } from "../observability/telemetry.js";
import type { ObjectStore } from "../storage/object-store.js";
import { tenantDatabasePaths } from "./tenant-paths.js";

export interface ObjectGcOptions {
	readonly dataDir: string;
	readonly objects: ObjectStore;
	/** 对象创建后至少保留多久才允许回收，避免与进行中的上传竞争。 */
	readonly graceMs?: number;
	readonly batchSize?: number;
	readonly now?: () => number;
	readonly telemetry?: Telemetry;
}

export interface ObjectGcResult {
	readonly tenants: number;
	readonly scanned: number;
	readonly deleted: number;
	readonly failed: number;
}

const DEFAULT_GRACE_MS = 24 * 60 * 60 * 1_000;

/**
 * 回收没有被任何故事引用、且超过宽限期的对象。
 * 先删存储对象再删引用行：删除失败时保留引用，下一轮重试。
 */
export async function runObjectGcPass(
	options: ObjectGcOptions,
): Promise<ObjectGcResult> {
	const now = options.now ?? (() => Date.now());
	const graceMs = Math.max(0, options.graceMs ?? DEFAULT_GRACE_MS);
	const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 1_000));
	const cutoff = new Date(now() - graceMs).toISOString();
	const result = { tenants: 0, scanned: 0, deleted: 0, failed: 0 };

	for (const path of tenantDatabasePaths(options.dataDir)) {
		const store = StoryStore.open(path);
		try {
			const orphans = store.uow.run((ports) =>
				listOrphanObjectRefs(ports.sqlite, {
					olderThan: cutoff,
					limit: batchSize,
				}),
			);
			result.tenants += 1;
			result.scanned += orphans.length;
			for (const ref of orphans) {
				try {
					await options.objects.delete(ref.storageKey);
					store.uow.run((ports) => {
						deleteObjectRef(ports.sqlite, ref.id);
					});
					result.deleted += 1;
				} catch (error) {
					result.failed += 1;
					options.telemetry?.log("warn", "对象 GC 删除失败", {
						objectRefId: ref.id,
						storageKey: ref.storageKey,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		} finally {
			store.close();
		}
	}
	return result;
}
