-- Row-Level Security for the tenancy and identity core.
--
-- Section 4 of the specification requires RLS as an additional defence layer and forbids
-- claiming it effective until integration tests prove isolation under pooled connections.
-- The proof lives in test/integration/rls.spec.ts; this migration only installs the contract.
--
-- Two facts make the policies below meaningful:
--   1. PostgreSQL bypasses RLS for superusers and for the table owner, so the application
--      must connect as a non-superuser role. That role is created here.
--   2. The tenant is carried in a transaction-local setting, app.tenant_id, set by whatever
--      establishes request context. This migration does not decide who sets it.

-- The restricted application role. NOSUPERUSER and NOBYPASSRLS are the point of it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pharmacy_app') THEN
    CREATE ROLE pharmacy_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO pharmacy_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pharmacy_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pharmacy_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pharmacy_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO pharmacy_app;

-- The tenant carried by the current transaction. NULL when nothing set it, so an
-- unauthenticated connection sees no tenant rows at all rather than all of them.
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

-- Tenant root: a tenant sees only itself.
ALTER TABLE "business_tenant" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "business_tenant"
  USING (id = app_current_tenant_id())
  WITH CHECK (id = app_current_tenant_id());

-- Branch-scoped tables.
ALTER TABLE "branch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branch"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Tenant-scoped tables.
ALTER TABLE "membership" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "membership"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "role" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "role"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "role_permission" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "role_permission"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "membership_role" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "membership_role"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

ALTER TABLE "membership_branch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "membership_branch"
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

-- Deliberately not row-level secured here:
--   "user"       global identity; a person is not owned by a tenant. Access control for user
--                rows belongs to the authentication task, and until then this table is
--                readable by the application role. Recorded as a risk, not glossed over.
--   "permission" global reference data, the same for every tenant.
