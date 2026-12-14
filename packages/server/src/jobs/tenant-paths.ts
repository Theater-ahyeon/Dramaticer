import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** 列出数据目录下所有已存在的租户库；目录名即组织 ID。 */
export function tenantDatabasePaths(dataDir: string): readonly string[] {
	const tenantsDir = join(dataDir, "tenants");
	if (!existsSync(tenantsDir)) return [];
	const paths: string[] = [];
	for (const entry of readdirSync(tenantsDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const path = join(tenantsDir, entry.name, "story.sqlite");
		if (existsSync(path)) paths.push(path);
	}
	return paths;
}

/** 从租户库路径反推组织 ID；供 worker 按组织解析配置。 */
export function tenantOrgId(databasePath: string): string | null {
	const segments = databasePath.split(/[\\/]/);
	const index = segments.lastIndexOf("tenants");
	const orgId = index >= 0 ? segments[index + 1] : undefined;
	return orgId === undefined || orgId.length === 0 ? null : orgId;
}
