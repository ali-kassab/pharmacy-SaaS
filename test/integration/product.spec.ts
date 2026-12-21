import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Tenant products: scoped to one pharmacy, priced exactly, and isolated by Row-Level Security
 * rather than by the query alone.
 */
describe('tenant products (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let medicineId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Products A ${suffix}`, slug: `products-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Products B ${suffix}`, slug: `products-b-${suffix}` },
      })
    ).id;
    medicineId = (
      await owner.medicine.create({
        data: {
          brandName: `Product medicine ${suffix}`,
          activeIngredient: 'Paracetamol',
          manufacturer: 'Test',
          strength: '500 mg',
          dosageForm: 'Tablet',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.medicine.deleteMany({ where: { id: medicineId } });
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

  it('creates a product for the tenant and keeps the price exact', async () => {
    const created = await asTenant(tenantA, (tx) =>
      tx.product.create({
        data: {
          tenantId: tenantA,
          medicineId,
          name: `Panadol 500 ${suffix}`,
          unit: 'box',
          barcode: `6222${suffix}`,
          sellPrice: '27.3500',
        },
      }),
    );

    expect(created.sellPrice.toString()).toBe('27.35');

    const read = await asTenant(tenantA, (tx) =>
      tx.product.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(read.sellPrice.toString()).toBe('27.35');
  });

  it('does not round a four-decimal price', async () => {
    const created = await asTenant(tenantA, (tx) =>
      tx.product.create({
        data: {
          tenantId: tenantA,
          name: `Fractional ${suffix}`,
          unit: 'strip',
          sellPrice: '3.0451',
        },
      }),
    );

    expect(created.sellPrice.toString()).toBe('3.0451');
  });

  it('hides one tenant products from another', async () => {
    const visibleToB = await asTenant(tenantB, (tx) => tx.product.findMany());

    expect(visibleToB).toHaveLength(0);
  });

  it('refuses a product row written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.product.create({
          data: { tenantId: tenantB, name: `Smuggled ${suffix}`, unit: 'box', sellPrice: '1.0000' },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('rejects a duplicate name inside one tenant but allows it in another', async () => {
    const name = `Shared name ${suffix}`;
    await asTenant(tenantA, (tx) =>
      tx.product.create({ data: { tenantId: tenantA, name, unit: 'box', sellPrice: '1.0000' } }),
    );

    await expect(
      asTenant(tenantA, (tx) =>
        tx.product.create({ data: { tenantId: tenantA, name, unit: 'box', sellPrice: '2.0000' } }),
      ),
    ).rejects.toMatchObject({ code: 'P2002' });

    const inB = await asTenant(tenantB, (tx) =>
      tx.product.create({ data: { tenantId: tenantB, name, unit: 'box', sellPrice: '3.0000' } }),
    );
    expect(inB.name).toBe(name);
  });

  it('links a product to a global medicine', async () => {
    const product = await asTenant(tenantA, (tx) =>
      tx.product.findFirstOrThrow({ where: { medicineId } }),
    );
    const medicine = await owner.medicine.findUniqueOrThrow({ where: { id: product.medicineId! } });

    expect(medicine.activeIngredient).toBe('Paracetamol');
  });
});
