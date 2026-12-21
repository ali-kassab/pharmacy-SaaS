import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Branch stock: quantities at a branch, batches with expiry, and an append-only movement log.
 *
 * RLS isolates tenants; branch filtering inside a tenant is the application's job, which is why
 * these tests check tenant isolation here and leave branch scoping to the module that queries it.
 */
describe('branch stock (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let productA: string;
  let productB: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Stock A ${suffix}`, slug: `stock-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Stock B ${suffix}`, slug: `stock-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    productA = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Stock product A ${suffix}`,
          unit: 'box',
          sellPrice: '10.0000',
        },
      })
    ).id;
    productB = (
      await owner.product.create({
        data: {
          tenantId: tenantB,
          name: `Stock product B ${suffix}`,
          unit: 'box',
          sellPrice: '20.0000',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.stockBatch.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  async function asTenant<T>(tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return app.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  it('records a quantity for a product at a branch', async () => {
    const item = await asTenant(tenantA, (tx) =>
      tx.stockItem.create({
        data: { tenantId: tenantA, branchId: branchA, productId: productA, quantity: '12.500' },
      }),
    );

    expect(item.quantity.toString()).toBe('12.5');
  });

  it('keeps one row per product per branch', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.stockItem.create({
          data: { tenantId: tenantA, branchId: branchA, productId: productA, quantity: '1.000' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('stores a batch with its expiry date', async () => {
    const batch = await asTenant(tenantA, (tx) =>
      tx.stockBatch.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          productId: productA,
          batchNumber: `B-${suffix}`,
          expiryDate: new Date('2027-06-30T00:00:00Z'),
          quantity: '12.500',
        },
      }),
    );

    expect(batch.expiryDate?.toISOString().slice(0, 10)).toBe('2027-06-30');
  });

  it('refuses a stock row that points at another tenant product', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.stockItem.create({
          data: { tenantId: tenantA, branchId: branchA, productId: productB, quantity: '1.000' },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint/i);
  });

  it('records a movement with its reason', async () => {
    const movement = await asTenant(tenantA, (tx) =>
      tx.stockMovement.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          productId: productA,
          quantityDelta: '12.500',
          reason: 'RECEIPT',
          referenceType: 'purchase_invoice',
          referenceId: `PO-${suffix}`,
        },
      }),
    );

    expect(movement.quantityDelta.toString()).toBe('12.5');
    expect(movement.reason).toBe('RECEIPT');
  });

  it('denies UPDATE and DELETE on movements to the application role', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.stockMovement.updateMany({
          where: { tenantId: tenantA },
          data: { reason: 'ADJUSTMENT' },
        }),
      ),
    ).rejects.toThrow(/permission denied|denied/i);

    await expect(
      asTenant(tenantA, (tx) => tx.stockMovement.deleteMany({ where: { tenantId: tenantA } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });

  it('hides one tenant stock from another', async () => {
    const items = await asTenant(tenantB, (tx) => tx.stockItem.findMany());
    const movements = await asTenant(tenantB, (tx) => tx.stockMovement.findMany());

    expect(items).toHaveLength(0);
    expect(movements).toHaveLength(0);
  });

  it('keeps the two tenants separate even when both have a branch with the same code', async () => {
    const item = await asTenant(tenantB, (tx) =>
      tx.stockItem.create({
        data: { tenantId: tenantB, branchId: branchB, productId: productB, quantity: '5.000' },
      }),
    );

    expect(item.branchId).toBe(branchB);

    const visibleToA = await asTenant(tenantA, (tx) => tx.stockItem.findMany());
    expect(visibleToA.map((row) => row.id)).not.toContain(item.id);
  });
});
