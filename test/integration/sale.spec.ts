import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * The sale tables: money stored exactly, tenant-isolated, and never deleted.
 *
 * The API that creates a sale is a separate task; this suite pins the shape the money lives in,
 * because a wrong column type here would silently round every price in the system.
 */
describe('sales schema (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let productA: string;
  let saleId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Sale A ${suffix}`, slug: `sale-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Sale B ${suffix}`, slug: `sale-b-${suffix}` },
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
          name: `Sale product ${suffix}`,
          unit: 'box',
          sellPrice: '27.3500',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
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

  it('stores a sale with exact money and its lines', async () => {
    const { sale, lines } = await asTenant(tenantA, async (tx) => {
      const created = await tx.sale.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          subtotal: '54.70',
          discountTotal: '0.20',
          total: '54.50',
        },
      });

      await tx.saleLine.create({
        data: {
          tenantId: tenantA,
          saleId: created.id,
          productId: productA,
          quantity: '2.000',
          unitPrice: '27.3500',
          discount: '0.20',
          lineTotal: '54.50',
        },
      });

      const rows = await tx.saleLine.findMany({ where: { saleId: created.id } });
      return { sale: created, lines: rows };
    });

    saleId = sale.id;
    expect(sale.total.toFixed(2)).toBe('54.50');
    expect(lines).toHaveLength(1);
    expect(lines[0].unitPrice.toFixed(4)).toBe('27.3500');
  });

  it('hides one tenant sales from another', async () => {
    const sales = await asTenant(tenantB, (tx) => tx.sale.findMany());
    const lines = await asTenant(tenantB, (tx) => tx.saleLine.findMany());

    expect(sales).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it('refuses a sale line that points at another tenant product', async () => {
    const foreignProduct = await owner.product.create({
      data: { tenantId: tenantB, name: `Foreign ${suffix}`, unit: 'box', sellPrice: '1.0000' },
    });

    await expect(
      asTenant(tenantA, (tx) =>
        tx.saleLine.create({
          data: {
            tenantId: tenantA,
            saleId,
            productId: foreignProduct.id,
            quantity: '1.000',
            unitPrice: '1.0000',
            lineTotal: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);

    await owner.product.delete({ where: { id: foreignProduct.id } });
  });

  it('refuses a sale row written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.sale.create({
          data: {
            tenantId: tenantB,
            branchId: branchB,
            subtotal: '1.00',
            total: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('does not let the application role delete a sale', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.sale.delete({ where: { id: saleId } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });

  it('does not let the application role delete a sale line', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.saleLine.deleteMany({ where: { tenantId: tenantA } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });

  it('carries no invoice number column, because numbering is still an open decision', async () => {
    const sql = "SELECT column_name FROM information_schema.columns WHERE table_name = 'sale'";
    const columns = await owner.$queryRawUnsafe<{ column_name: string }[]>(sql);

    expect(columns.map((column) => column.column_name)).not.toContain('number');
  });
});
