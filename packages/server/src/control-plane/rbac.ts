import type { ControlPlaneRole } from "./types.js";

export const CONTROL_PLANE_PERMISSIONS = [
	"org:read",
	"org:write",
	"member:read",
	"member:write",
	"tenant:read",
	"story:read",
	"story:write",
	"usage:read",
	"usage:write",
	"audit:read",
	"billing:read",
	"billing:write",
	"plugin:read",
	"plugin:write",
	"webhook:read",
	"webhook:write",
] as const;

export type ControlPlanePermission = (typeof CONTROL_PLANE_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Readonly<
	Record<ControlPlaneRole, ReadonlySet<ControlPlanePermission>>
> = {
	owner: new Set(CONTROL_PLANE_PERMISSIONS),
	admin: new Set([
		"org:read",
		"org:write",
		"member:read",
		"member:write",
		"tenant:read",
		"story:read",
		"story:write",
		"usage:read",
		"usage:write",
		"audit:read",
		"plugin:read",
		"plugin:write",
		"webhook:read",
		"webhook:write",
	]),
	editor: new Set([
		"org:read",
		"tenant:read",
		"story:read",
		"story:write",
		"usage:read",
		"plugin:read",
	]),
	viewer: new Set([
		"org:read",
		"story:read",
		"usage:read",
		"plugin:read",
		"webhook:read",
	]),
	billing: new Set(["org:read", "usage:read", "billing:read", "billing:write"]),
};

export function roleHasPermission(
	role: ControlPlaneRole,
	permission: ControlPlanePermission,
): boolean {
	return ROLE_PERMISSIONS[role].has(permission);
}

/** 角色等级只用于“至少 admin”这类粗粒度判断；细粒度一律走权限表。 */
export function roleRank(role: ControlPlaneRole): number {
	switch (role) {
		case "owner":
			return 5;
		case "admin":
			return 4;
		case "editor":
			return 3;
		case "billing":
			return 2;
		case "viewer":
			return 1;
	}
}
