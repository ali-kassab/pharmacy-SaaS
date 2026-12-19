import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * Proof that Row-Level Security actually isolates tenants.
 *
 * Section 4 of the specification forbids claiming RLS effective until integration tests prove
 * isolation under pooled connections. This suite is that proof, and it is the only reason the
 * word "enforced" is allowed anywhere in the documentation.
 *
 * Two connections are used:
 *   - the owner connection (DATABASE_URL), a superuser, which bypasses RLS and sets the fixtures up;
 *   - the application role (pharmacy_app), which the policies apply to.
 */
function applicationRoleUrl(base: string): string {
  const url = new URL(base);
  url.username = 'pharmacy_app';
  url.password = '';
  return url.toString();
}

describe('row-level security (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA1: string;
  let branchA2: string;
  let branchB1: string;

  async function withTenant<T>(tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return app.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required for the RLS integration tests');
    }

    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    const a = await owner.businessTenant.create({
      data: { name: `RLS A ${suffix}`, slug: `rls-a-${suffix}` },
    });
    const b = await owner.businessTenant.create({
      data: { name: `RLS B ${suffix}`, slug: `rls-b-${suffix}` },
    });
    tenantA = a.id;
    tenantB = b.id;

    branchA1 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'A one', code: 'A1' } })
    ).id;
    branchA2 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'A two', code: 'A2' } })
    ).id;
    branchB1 = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'B one', code: 'B1' } })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  it('shows a tenant only its own rows inside a transaction that set the tenant', async () => {
    const branches = await withTenant(tenantA, (tx) =>
      tx.branch.findMany({ orderBy: { code: 'asc' } }),
    );

    expect(branches.map((branch) => branch.id).sort()).toEqual([branchA1, branchA2].sort());
    expect(branches.map((branch) => branch.id)).not.toContain(branchB1);
  });

  it('shows nothing when no tenant was set, rather than everything', async () => {
    const branches = await app.$transaction((tx) => tx.branch.findMany());
    const tenants = await app.$transaction((tx) => tx.businessTenant.findMany());

    expect(branches).toHaveLength(0);
    expect(tenants).toHaveLength(0);
  });

  it('refuses to write a row belonging to another tenant', async () => {
    await expect(
      withTenant(tenantA, (tx) =>
        tx.branch.create({ data: { tenantId: tenantB, name: 'Smuggled', code: 'SMUGGLE' } }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('keeps pooled connections isolated under concurrent load', async () => {
    const runs = Array.from({ length: 12 }, (_, index) => {
      const tenantId = index % 2 === 0 ? tenantA : tenantB;
      return withTenant(tenantId, async (tx) => {
        const branches = await tx.branch.findMany();
        const tenants = await tx.businessTenant.findMany();
        return {
          tenantId,
          branchTenantIds: branches.map((branch) => branch.tenantId),
          tenantIds: tenants.map((tenant) => tenant.id),
        };
      });
    });

    const results = await Promise.all(runs);

    for (const result of results) {
      expect(new Set(result.branchTenantIds)).toEqual(new Set([result.tenantId]));
      expect(result.tenantIds).toEqual([result.tenantId]);
    }
  });

  it('documents the superuser bypass: the owner connection sees every tenant', async () => {
    const tenants = await owner.businessTenant.findMany({
      where: { id: { in: [tenantA, tenantB] } },
    });

    expect(tenants).toHaveLength(2);
  });
});
