export type CardDependencyKind = "plugin" | "playpack";
export type CardDependencyLevel = "required" | "recommended";
export type CardDependencyStatus =
	| "missing"
	| "version-mismatch"
	| "unknown-version";

/** 本机可用的一项插件或玩法包；版本未知时只按名称匹配。 */
export interface InstalledCardDependency {
	readonly name: string;
	readonly version?: string;
}

/** 导入卡片时用来核对依赖的本机清单。 */
export interface CardDependencyCatalog {
	readonly plugins: readonly InstalledCardDependency[];
	readonly playpacks: readonly InstalledCardDependency[];
}

/** 一条未满足的依赖；`message` 是可以直接展示给用户的安装建议。 */
export interface CardDependencyIssue {
	readonly kind: CardDependencyKind;
	readonly level: CardDependencyLevel;
	readonly name: string;
	readonly versionRange: string | null;
	readonly installedVersion: string | null;
	readonly status: CardDependencyStatus;
	readonly message: string;
}

export interface CardDependencyReport {
	/** 必需依赖是否全部满足；推荐依赖不影响这个值。 */
	readonly satisfied: boolean;
	readonly issues: readonly CardDependencyIssue[];
}
