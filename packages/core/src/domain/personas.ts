/** 全局玩家人设模板（跨故事复用，开局时写入故事设置）。 */
export interface PersonaRecord {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly defaultRoleSlot: string | null;
	readonly avatarMediaId?: string | null;
	readonly injectPosition?: string | null;
	readonly injectDepth?: number | null;
	readonly injectRole?: string | null;
	readonly defaultCardId?: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface CreatePersonaInput {
	readonly id?: string;
	readonly name: string;
	readonly description: string;
	readonly defaultRoleSlot?: string | null;
	readonly avatarMediaId?: string | null;
	readonly injectPosition?: string | null;
	readonly injectDepth?: number | null;
	readonly injectRole?: string | null;
	readonly defaultCardId?: string | null;
	readonly createdAt?: string;
}

export interface UpdatePersonaInput {
	readonly name?: string;
	readonly description?: string;
	readonly defaultRoleSlot?: string | null;
	readonly avatarMediaId?: string | null;
	readonly injectPosition?: string | null;
	readonly injectDepth?: number | null;
	readonly injectRole?: string | null;
	readonly defaultCardId?: string | null;
}

export function normalizeOptionalPersonaText(
	value: unknown,
	label: string,
): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string")
		throw new Error(`${label} 必须是字符串或 null`);
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

export function normalizePersonaInjectDepth(value: unknown): number | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		throw new Error("注入深度必须是非负整数或 null");
	}
	return value;
}

export function assertPersonaName(value: unknown, label = "人设名称"): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

export function assertPersonaDescription(
	value: unknown,
	label = "人设描述",
): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

export function normalizeDefaultRoleSlot(
	value: unknown,
	label = "默认角色定位",
): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串或 null`);
	}
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}
