import { LATEST_SCHEMA_VERSION } from "@dramaticer/core";
import type { ApiErrorCode } from "@dramaticer/protocol";
import { hashAccountPassword, verifyAccountPassword } from "./passwords.js";
import { type ControlPlanePermission, roleHasPermission } from "./rbac.js";
import type { TokenClaims, TokenSigner } from "./tokens.js";
import type {
	ControlPlaneRole,
	ControlPlaneStore,
	MembershipRecord,
	OrgRecord,
	UserRecord,
} from "./types.js";

export class ControlPlaneError extends Error {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly details: unknown;

	constructor(
		status: number,
		code: ApiErrorCode,
		message: string,
		details?: unknown,
	) {
		super(message);
		this.name = "ControlPlaneError";
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

export interface AuthContext {
	readonly user: UserRecord;
	readonly claims: TokenClaims;
	readonly token: string;
}

export interface OrgContext {
	readonly org: OrgRecord;
	readonly role: ControlPlaneRole;
	readonly membership: MembershipRecord;
}

export interface RegisterInput {
	readonly email: string;
	readonly password: string;
	readonly displayName: string;
	readonly orgName?: string;
}

export interface AuthServiceOptions {
	readonly store: ControlPlaneStore;
	readonly signer: TokenSigner;
	readonly now?: () => number;
	readonly requestId?: () => string | null;
}

async function allocateSlug(
	store: ControlPlaneStore,
	base: string,
): Promise<string> {
	const normalized =
		base
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 32) || "org";
	for (let index = 0; index < 20; index += 1) {
		const candidate = index === 0 ? normalized : `${normalized}-${index + 1}`;
		if ((await store.getOrgBySlug(candidate)) === null) return candidate;
	}
	return `${normalized}-${Date.now().toString(36)}`;
}

function headerValue(
	headers: Readonly<Record<string, string | string[] | undefined>>,
	name: string,
): string | null {
	const raw = headers[name];
	if (typeof raw === "string" && raw.length > 0) return raw;
	if (Array.isArray(raw) && raw.length > 0) return raw[0] ?? null;
	return null;
}

/** 最小可用控制面鉴权：注册、登录、HMAC 会话、RBAC 与默认拒绝。 */
export class ControlPlaneAuth {
	readonly #store: ControlPlaneStore;
	readonly #signer: TokenSigner;
	readonly #now: () => number;

	constructor(options: AuthServiceOptions) {
		this.#store = options.store;
		this.#signer = options.signer;
		this.#now = options.now ?? (() => Date.now());
	}

	async register(input: RegisterInput): Promise<{
		readonly user: UserRecord;
		readonly org: OrgRecord;
		readonly token: string;
		readonly expiresAt: string;
	}> {
		if ((await this.#store.findUserByEmail(input.email)) !== null) {
			throw new ControlPlaneError(409, "conflict", "邮箱已被注册");
		}
		const passwordHash = await hashAccountPassword(input.password);
		const user = await this.#store.createUser({
			email: input.email,
			passwordHash,
			displayName: input.displayName,
		});
		const slug = await allocateSlug(
			this.#store,
			input.orgName ?? input.email.split("@")[0] ?? "org",
		);
		const org = await this.#store.createOrg({
			slug,
			name: input.orgName ?? `${input.displayName} 的工作区`,
			planId: "free",
			region: "local",
		});
		await this.#store.addMembership(org.id, user.id, "owner");
		await this.#store.createTenant({
			orgId: org.id,
			region: org.region,
			schemaVersion: LATEST_SCHEMA_VERSION,
		});
		await this.#store.appendAudit({
			orgId: org.id,
			actorUserId: user.id,
			actorType: "user",
			action: "auth.register",
			targetType: "user",
			targetId: user.id,
			requestId: null,
		});
		const signed = this.#signer.sign({
			sub: user.id,
			email: user.email,
			orgId: org.id,
		});
		return {
			user,
			org,
			token: signed.token,
			expiresAt: signed.expiresAt,
		};
	}

	async login(
		email: string,
		password: string,
	): Promise<{
		readonly user: UserRecord;
		readonly token: string;
		readonly expiresAt: string;
	}> {
		const user = await this.#store.findUserByEmail(email);
		const valid = await verifyAccountPassword(
			password,
			user?.passwordHash ?? null,
		);
		if (user === null || !valid) {
			await this.#store.appendAudit({
				actorType: "system",
				action: "auth.login_failed",
				metadata: { email: email.trim().toLowerCase() },
			});
			throw new ControlPlaneError(401, "unauthorized", "邮箱或密码不正确");
		}
		if (user.status !== "active") {
			throw new ControlPlaneError(403, "forbidden", "账号不可用");
		}
		await this.#store.appendAudit({
			actorUserId: user.id,
			actorType: "user",
			action: "auth.login",
			targetType: "user",
			targetId: user.id,
		});
		const signed = this.#signer.sign({
			sub: user.id,
			email: user.email,
		});
		return { user, token: signed.token, expiresAt: signed.expiresAt };
	}

	async authenticate(
		headers: Readonly<Record<string, string | string[] | undefined>>,
	): Promise<AuthContext> {
		const authorization = headerValue(headers, "authorization");
		if (authorization === null || !authorization.startsWith("Bearer ")) {
			throw new ControlPlaneError(401, "unauthorized", "缺少 Bearer 会话令牌");
		}
		const token = authorization.slice("Bearer ".length).trim();
		const claims = this.#signer.verify(token);
		if (claims === null) {
			throw new ControlPlaneError(401, "unauthorized", "会话令牌无效或已过期");
		}
		const user = await this.#store.getUser(claims.sub);
		if (user === null || user.status !== "active") {
			throw new ControlPlaneError(401, "unauthorized", "账号不存在或不可用");
		}
		return { user, claims, token };
	}

	async listOrgs(
		context: AuthContext,
	): Promise<readonly { org: OrgRecord; role: ControlPlaneRole }[]> {
		return await this.orgsForUser(context.user.id);
	}

	async orgsForUser(
		userId: string,
	): Promise<readonly { org: OrgRecord; role: ControlPlaneRole }[]> {
		const orgs = await this.#store.listOrgsForUser(userId);
		const result: { org: OrgRecord; role: ControlPlaneRole }[] = [];
		for (const org of orgs) {
			const membership = await this.#store.getMembership(org.id, userId);
			if (membership !== null) {
				result.push({ org, role: membership.role });
			}
		}
		return result;
	}

	async requireOrg(
		context: AuthContext,
		orgId: string,
		permission: ControlPlanePermission,
	): Promise<OrgContext> {
		const org = await this.#store.getOrg(orgId);
		if (org === null) {
			throw new ControlPlaneError(404, "not_found", "组织不存在");
		}
		if (org.status === "suspended" || org.status === "deleted") {
			throw new ControlPlaneError(403, "forbidden", "组织不可用");
		}
		const membership = await this.#store.getMembership(orgId, context.user.id);
		if (membership === null) {
			throw new ControlPlaneError(403, "forbidden", "没有该组织的访问权限");
		}
		if (!roleHasPermission(membership.role, permission)) {
			throw new ControlPlaneError(
				403,
				"forbidden",
				"当前角色没有执行该操作的权限",
			);
		}
		return { org, role: membership.role, membership };
	}

	async addMember(
		context: AuthContext,
		orgId: string,
		email: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord> {
		await this.requireOrg(context, orgId, "member:write");
		const user = await this.#store.findUserByEmail(email);
		if (user === null) {
			throw new ControlPlaneError(404, "not_found", "用户不存在");
		}
		const membership = await this.#store.addMembership(orgId, user.id, role);
		await this.#store.appendAudit({
			orgId,
			actorUserId: context.user.id,
			actorType: "user",
			action: "member.add",
			targetType: "user",
			targetId: user.id,
			metadata: { role },
		});
		return membership;
	}

	async updateMemberRole(
		context: AuthContext,
		orgId: string,
		userId: string,
		role: ControlPlaneRole,
	): Promise<MembershipRecord> {
		const scope = await this.requireOrg(context, orgId, "member:write");
		const target = await this.#store.getMembership(orgId, userId);
		if (target === null) {
			throw new ControlPlaneError(404, "not_found", "成员不存在");
		}
		if (role === "owner" && scope.role !== "owner") {
			throw new ControlPlaneError(
				403,
				"forbidden",
				"只有 owner 可以授予 owner 角色",
			);
		}
		if (target.role === "owner" && scope.role !== "owner") {
			throw new ControlPlaneError(
				403,
				"forbidden",
				"只有 owner 可以修改 owner 的成员关系",
			);
		}
		if (target.role === "owner" && role !== "owner") {
			await this.#assertNotLastOwner(orgId, "不能移除最后一个 owner");
		}
		const updated = await this.#store.updateMembershipRole(orgId, userId, role);
		if (updated === null) {
			throw new ControlPlaneError(404, "not_found", "成员不存在");
		}
		await this.#store.appendAudit({
			orgId,
			actorUserId: context.user.id,
			actorType: "user",
			action: "member.role_change",
			targetType: "user",
			targetId: userId,
			metadata: { from: target.role, to: role },
		});
		return updated;
	}

	async removeMember(
		context: AuthContext,
		orgId: string,
		userId: string,
	): Promise<void> {
		const scope = await this.requireOrg(context, orgId, "member:write");
		const target = await this.#store.getMembership(orgId, userId);
		if (target === null) {
			throw new ControlPlaneError(404, "not_found", "成员不存在");
		}
		if (target.role === "owner") {
			if (scope.role !== "owner") {
				throw new ControlPlaneError(
					403,
					"forbidden",
					"只有 owner 可以移除 owner",
				);
			}
			await this.#assertNotLastOwner(orgId, "不能移除最后一个 owner");
		}
		const removed = await this.#store.removeMembership(orgId, userId);
		if (!removed) {
			throw new ControlPlaneError(404, "not_found", "成员不存在");
		}
		await this.#store.appendAudit({
			orgId,
			actorUserId: context.user.id,
			actorType: "user",
			action: "member.remove",
			targetType: "user",
			targetId: userId,
			metadata: { role: target.role },
		});
	}

	async #assertNotLastOwner(orgId: string, message: string): Promise<void> {
		const memberships = await this.#store.listMemberships(orgId);
		const owners = memberships.filter((item) => item.role === "owner");
		if (owners.length <= 1) {
			throw new ControlPlaneError(409, "conflict", message);
		}
	}

	async updateOrg(
		context: AuthContext,
		orgId: string,
		input: { readonly name?: string; readonly planId?: string },
	): Promise<OrgRecord> {
		await this.requireOrg(context, orgId, "org:write");
		const updated = await this.#store.updateOrg(orgId, input);
		if (updated === null) {
			throw new ControlPlaneError(404, "not_found", "组织不存在");
		}
		await this.#store.appendAudit({
			orgId,
			actorUserId: context.user.id,
			actorType: "user",
			action: "org.update",
			targetType: "org",
			targetId: orgId,
			metadata: { fields: Object.keys(input) },
		});
		return updated;
	}

	currentEpochSeconds(): number {
		return Math.floor(this.#now() / 1000);
	}
}
