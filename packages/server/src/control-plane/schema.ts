import type { Migration } from "./migrations.js";

/**
 * 控制面 Postgres schema（目标环境 PostgreSQL 16+）。
 * 不依赖扩展：邮箱/ slug 的唯一性用 lower(...) 唯一索引表达，
 * inet 用 text，数组用 jsonb，便于 pg-mem 等测试环境执行。
 */
export const CONTROL_PLANE_MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		description:
			"控制面基础表：身份、组织、成员、租户注册、订阅、用量、审计、设备与插件市场",
		statements: [
			`CREATE TABLE IF NOT EXISTS schema_migrations (
				version integer PRIMARY KEY,
				description text NOT NULL,
				applied_at timestamptz NOT NULL DEFAULT now()
			)`,
			`CREATE TABLE IF NOT EXISTS users (
				id text PRIMARY KEY,
				email text NOT NULL,
				email_verified_at timestamptz,
				password_hash text,
				display_name text NOT NULL,
				locale text NOT NULL DEFAULT 'zh-CN',
				status text NOT NULL DEFAULT 'active'
					CHECK (status IN ('active','suspended','deleted')),
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email))",
			`CREATE TABLE IF NOT EXISTS identities (
				id text PRIMARY KEY,
				user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				provider text NOT NULL,
				subject text NOT NULL,
				email text,
				created_at timestamptz NOT NULL DEFAULT now(),
				UNIQUE (provider, subject)
			)`,
			"CREATE INDEX IF NOT EXISTS identities_user_idx ON identities (user_id)",
			`CREATE TABLE IF NOT EXISTS passkeys (
				id text PRIMARY KEY,
				user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				credential_id text NOT NULL UNIQUE,
				public_key text NOT NULL,
				sign_count bigint NOT NULL DEFAULT 0,
				transports jsonb NOT NULL DEFAULT '[]'::jsonb,
				created_at timestamptz NOT NULL DEFAULT now(),
				last_used_at timestamptz
			)`,
			"CREATE INDEX IF NOT EXISTS passkeys_user_idx ON passkeys (user_id)",
			`CREATE TABLE IF NOT EXISTS orgs (
				id text PRIMARY KEY,
				slug text NOT NULL,
				name text NOT NULL,
				plan_id text NOT NULL DEFAULT 'free',
				region text NOT NULL DEFAULT 'local',
				status text NOT NULL DEFAULT 'active'
					CHECK (status IN ('active','past_due','suspended','deleted')),
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE UNIQUE INDEX IF NOT EXISTS orgs_slug_lower_idx ON orgs (lower(slug))",
			`CREATE TABLE IF NOT EXISTS memberships (
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				role text NOT NULL CHECK (role IN ('owner','admin','editor','viewer','billing')),
				created_at timestamptz NOT NULL DEFAULT now(),
				PRIMARY KEY (org_id, user_id)
			)`,
			"CREATE INDEX IF NOT EXISTS memberships_user_idx ON memberships (user_id)",
			`CREATE TABLE IF NOT EXISTS tenant_databases (
				org_id text PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
				region text NOT NULL,
				volume_id text NOT NULL,
				schema_version integer NOT NULL,
				lease_owner text,
				lease_fencing_token bigint NOT NULL DEFAULT 0,
				lease_expires_at timestamptz,
				status text NOT NULL DEFAULT 'provisioning'
					CHECK (status IN ('provisioning','ready','migrating','disabled')),
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now()
			)`,
			`CREATE TABLE IF NOT EXISTS subscriptions (
				id text PRIMARY KEY,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				provider text NOT NULL,
				provider_customer_id text NOT NULL,
				provider_subscription_id text,
				price_id text NOT NULL,
				status text NOT NULL,
				current_period_start timestamptz NOT NULL,
				current_period_end timestamptz NOT NULL,
				cancel_at_period_end boolean NOT NULL DEFAULT false,
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE INDEX IF NOT EXISTS subscriptions_org_idx ON subscriptions (org_id)",
			`CREATE TABLE IF NOT EXISTS entitlements (
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				feature text NOT NULL,
				limit_value bigint NOT NULL,
				used_value bigint NOT NULL DEFAULT 0,
				reset_at timestamptz,
				PRIMARY KEY (org_id, feature)
			)`,
			`CREATE TABLE IF NOT EXISTS usage_events (
				id text PRIMARY KEY,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				story_id text,
				run_id text,
				role text NOT NULL,
				provider text NOT NULL,
				model text NOT NULL,
				input_tokens bigint NOT NULL DEFAULT 0,
				output_tokens bigint NOT NULL DEFAULT 0,
				cached_tokens bigint NOT NULL DEFAULT 0,
				cost_micros bigint NOT NULL DEFAULT 0,
				currency text NOT NULL DEFAULT 'USD',
				idempotency_key text,
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE INDEX IF NOT EXISTS usage_events_org_time_idx ON usage_events (org_id, created_at DESC)",
			"CREATE UNIQUE INDEX IF NOT EXISTS usage_events_idempotency_idx ON usage_events (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL",
			`CREATE TABLE IF NOT EXISTS model_credentials (
				id text PRIMARY KEY,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				provider text NOT NULL,
				label text NOT NULL,
				ciphertext text NOT NULL,
				kms_key_id text NOT NULL,
				key_last4 text,
				status text NOT NULL DEFAULT 'active'
					CHECK (status IN ('active','revoked','invalid')),
				created_at timestamptz NOT NULL DEFAULT now(),
				rotated_at timestamptz
			)`,
			"CREATE INDEX IF NOT EXISTS model_credentials_org_idx ON model_credentials (org_id)",
			`CREATE TABLE IF NOT EXISTS audit_events (
				id text PRIMARY KEY,
				org_id text REFERENCES orgs(id) ON DELETE SET NULL,
				actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
				actor_type text NOT NULL CHECK (actor_type IN ('user','system','admin','api_key')),
				action text NOT NULL,
				target_type text,
				target_id text,
				request_id text,
				ip text,
				user_agent text,
				metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE INDEX IF NOT EXISTS audit_events_org_time_idx ON audit_events (org_id, created_at DESC)",
			"CREATE INDEX IF NOT EXISTS audit_events_action_idx ON audit_events (action, created_at DESC)",
			`CREATE TABLE IF NOT EXISTS devices (
				id text PRIMARY KEY,
				user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				name text NOT NULL,
				public_key text NOT NULL,
				last_seen_at timestamptz,
				revoked_at timestamptz,
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE INDEX IF NOT EXISTS devices_org_idx ON devices (org_id)",
			`CREATE TABLE IF NOT EXISTS sync_cursors (
				device_id text NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				last_seq bigint NOT NULL DEFAULT 0,
				updated_at timestamptz NOT NULL DEFAULT now(),
				PRIMARY KEY (device_id, org_id)
			)`,
			`CREATE TABLE IF NOT EXISTS plugin_publishers (
				id text PRIMARY KEY,
				name text NOT NULL,
				verified boolean NOT NULL DEFAULT false,
				public_key text NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now()
			)`,
			`CREATE TABLE IF NOT EXISTS plugin_versions (
				id text PRIMARY KEY,
				plugin_id text NOT NULL,
				version text NOT NULL,
				publisher_id text NOT NULL REFERENCES plugin_publishers(id),
				manifest jsonb NOT NULL,
				signature text NOT NULL,
				sbom jsonb,
				status text NOT NULL DEFAULT 'draft'
					CHECK (status IN ('draft','review','published','revoked')),
				created_at timestamptz NOT NULL DEFAULT now(),
				UNIQUE (plugin_id, version)
			)`,
			`CREATE TABLE IF NOT EXISTS idempotency_keys (
				org_id text NOT NULL,
				key text NOT NULL,
				request_hash text NOT NULL,
				status text NOT NULL CHECK (status IN ('in_progress','completed','failed')),
				response_status integer,
				response_body jsonb,
				expires_at timestamptz NOT NULL,
				PRIMARY KEY (org_id, key)
			)`,
			"CREATE INDEX IF NOT EXISTS idempotency_keys_expiry_idx ON idempotency_keys (expires_at)",
			`CREATE TABLE IF NOT EXISTS feature_flags (
				key text PRIMARY KEY,
				description text NOT NULL,
				enabled boolean NOT NULL DEFAULT false,
				rollout jsonb NOT NULL DEFAULT '{}'::jsonb,
				updated_at timestamptz NOT NULL DEFAULT now()
			)`,
		],
	},
	{
		version: 2,
		description: "登录失败计数：多实例共享的滑动窗口限流",
		statements: [
			`CREATE TABLE IF NOT EXISTS login_failures (
				client_key text NOT NULL,
				failure_at timestamptz NOT NULL DEFAULT now()
			)`,
			"CREATE INDEX IF NOT EXISTS login_failures_key_time_idx ON login_failures (client_key, failure_at DESC)",
			"CREATE INDEX IF NOT EXISTS login_failures_time_idx ON login_failures (failure_at)",
		],
	},
	{
		version: 3,
		description: "webhook 订阅与投递记录：密钥只存信封加密密文与末四位",
		statements: [
			`CREATE TABLE IF NOT EXISTS webhook_endpoints (
				id text PRIMARY KEY,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				url text NOT NULL,
				secret_ciphertext text NOT NULL,
				secret_key_id text NOT NULL,
				secret_last4 text,
				enabled boolean NOT NULL DEFAULT true,
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now(),
				disabled_at timestamptz
			)`,
			"CREATE INDEX IF NOT EXISTS webhook_endpoints_org_idx ON webhook_endpoints (org_id, created_at DESC)",
			`CREATE TABLE IF NOT EXISTS webhook_deliveries (
				id text PRIMARY KEY,
				org_id text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
				endpoint_id text NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
				event_id text NOT NULL,
				kind text NOT NULL,
				status text NOT NULL CHECK (status IN ('pending','delivered','failed')),
				attempts integer NOT NULL DEFAULT 0,
				last_status_code integer,
				last_error text,
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now(),
				UNIQUE (endpoint_id, event_id)
			)`,
			"CREATE INDEX IF NOT EXISTS webhook_deliveries_org_idx ON webhook_deliveries (org_id, endpoint_id, created_at DESC)",
		],
	},
];

/** 生成给 DBA/迁移工具的纯 SQL 文本（不含参数）。 */
export function controlPlaneSchemaSql(): string {
	return CONTROL_PLANE_MIGRATIONS.flatMap((migration) =>
		migration.statements.map((statement) => `${statement};`),
	).join("\n\n");
}
