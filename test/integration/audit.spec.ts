import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * The audit log is append-only and tenant-scoped, enforced by the database rather than by
 * convention: RLS restricts reads and writes to the current tenant, and the application role
 * holds no UPDATE or DELETE grant on the table.
 */
describe('audit log (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let user: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Audit A ${suffix}`, slug: `audit-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Audit B ${suffix}`, slug: `audit-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    user = (
      await owner.user.create({
        data: { email: `auditor-${suffix}@example.test`, fullName: 'Auditor' },
      })
    ).id;
  });

  afterAll(async () => {
    await owner.auditLog.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
    await owner.branch.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
    await owner.businessTenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await owner.user.deleteMany({ where: { id: user } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  async function asTenant<T>(tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return app.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  it('records an entry through the application role and reads it back inside the tenant', async () => {
    const created = await asTenant(tenantA, (tx) =>
      tx.auditLog.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          actorUserId: user,
          action: 'branch.created',
          entityType: 'branch',
          entityId: branchA,
          metadata: { code: 'MAIN' },
        },
      }),
    );

    const rows = await asTenant(tenantA, (tx) => tx.auditLog.findMany());

    expect(rows.map((row) => row.id)).toContain(created.id);
    expect(rows.find((row) => row.id === created.id)?.action).toBe('branch.created');
  });

  it("hides another tenant's audit rows", async () => {
    const visibleToB = await asTenant(tenantB, (tx) => tx.auditLog.findMany());

    expect(visibleToB).toHaveLength(0);
  });

  it('refuses an audit row that names a branch of another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.auditLog.create({
          data: {
            tenantId: tenantA,
            branchId: branchB,
            action: 'branch.created',
            entityType: 'branch',
            entityId: branchB,
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint/i);
  });

  it('denies UPDATE to the application role', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.auditLog.updateMany({ where: { tenantId: tenantA }, data: { action: 'rewritten' } }),
      ),
    ).rejects.toThrow(/permission denied|denied/i);
  });

  it('denies DELETE to the application role', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.auditLog.deleteMany({ where: { tenantId: tenantA } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });
});
