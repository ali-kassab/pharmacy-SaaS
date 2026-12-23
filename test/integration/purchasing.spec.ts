import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * The purchasing tables: a supplier belongs to one business, an order belongs to one branch of it,
 * money is stored exactly, and nothing is deleted.
 *
 * The API that creates a purchase order is a separate task; this suite pins the shape the money and
 * the tenant boundary live in.
 */
describe('purchasing schema (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let supplierA: string;
  let productA: string;
  let orderId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Purchasing A ${suffix}`, slug: `purchasing-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Purchasing B ${suffix}`, slug: `purchasing-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    supplierA = (
      await owner.supplier.create({
        data: { tenantId: tenantA, name: `Supplier ${suffix}`, phone: '+201000000000' },
      })
    ).id;
    productA = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Purchasing product ${suffix}`,
          unit: 'box',
          sellPrice: '27.3500',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.purchaseOrderLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseOrder.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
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

  it('stores a purchase order with its lines and exact money', async () => {
    const { order, lines } = await asTenant(tenantA, async (tx) => {
      const created = await tx.purchaseOrder.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          supplierId: supplierA,
          status: 'ORDERED',
          orderedAt: new Date('2026-12-23T09:00:00.000Z'),
          expectedAt: new Date('2026-12-30T00:00:00.000Z'),
        },
      });

      await tx.purchaseOrderLine.create({
        data: {
          tenantId: tenantA,
          purchaseOrderId: created.id,
          productId: productA,
          quantity: '12.500',
          unitCost: '18.2750',
          lineTotal: '228.44',
        },
      });

      const rows = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: created.id } });
      return { order: created, lines: rows };
    });

    orderId = order.id;
    expect(order.status).toBe('ORDERED');
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity.toFixed(3)).toBe('12.500');
    expect(lines[0].unitCost.toFixed(4)).toBe('18.2750');
    expect(lines[0].lineTotal.toFixed(2)).toBe('228.44');
  });

  it('hides one tenant suppliers, orders and lines from another', async () => {
    const suppliers = await asTenant(tenantB, (tx) => tx.supplier.findMany());
    const orders = await asTenant(tenantB, (tx) => tx.purchaseOrder.findMany());
    const lines = await asTenant(tenantB, (tx) => tx.purchaseOrderLine.findMany());

    expect(suppliers).toHaveLength(0);
    expect(orders).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it('lets two tenants record the same supplier name, each with its own terms', async () => {
    const shared = `Shared supplier ${suffix}`;
    await owner.supplier.create({ data: { tenantId: tenantA, name: shared } });
    const other = await owner.supplier.create({ data: { tenantId: tenantB, name: shared } });

    expect(other.tenantId).toBe(tenantB);
    await owner.supplier.delete({ where: { id: other.id } });
    await owner.supplier.deleteMany({ where: { tenantId: tenantA, name: shared } });
  });

  it('refuses a purchase order pointing at another tenant branch', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseOrder.create({
          data: { tenantId: tenantA, branchId: branchB, supplierId: supplierA },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);
  });

  it('refuses a purchase order line pointing at another tenant product', async () => {
    const foreignProduct = await owner.product.create({
      data: { tenantId: tenantB, name: `Foreign ${suffix}`, unit: 'box', sellPrice: '1.0000' },
    });

    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseOrderLine.create({
          data: {
            tenantId: tenantA,
            purchaseOrderId: orderId,
            productId: foreignProduct.id,
            quantity: '1.000',
            unitCost: '1.0000',
            lineTotal: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);

    await owner.product.delete({ where: { id: foreignProduct.id } });
  });

  it('refuses a supplier row written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplier.create({ data: { tenantId: tenantB, name: `Wrong tenant ${suffix}` } }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('does not let the application role delete a purchase order', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.purchaseOrder.delete({ where: { id: orderId } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });

  it('does not let the application role delete a line of a sent order', async () => {
    // The order this suite raised is ORDERED, so the delete policy matches nothing: the row survives
    // whatever the caller asks for. A draft's lines are a different matter, and the next test covers them.
    const removed = await asTenant(tenantA, (tx) =>
      tx.purchaseOrderLine.deleteMany({ where: { tenantId: tenantA, purchaseOrderId: orderId } }),
    );

    expect(removed.count).toBe(0);
    const survivors = await owner.purchaseOrderLine.findMany({
      where: { purchaseOrderId: orderId },
    });
    expect(survivors).toHaveLength(1);
  });

  it('lets the application role change the lines of a draft order', async () => {
    const draft = await owner.purchaseOrder.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        supplierId: supplierA,
        status: 'DRAFT',
      },
    });
    await owner.purchaseOrderLine.create({
      data: {
        tenantId: tenantA,
        purchaseOrderId: draft.id,
        productId: productA,
        quantity: '1.000',
        unitCost: '2.0000',
        lineTotal: '2.00',
      },
    });

    const removed = await asTenant(tenantA, (tx) =>
      tx.purchaseOrderLine.deleteMany({ where: { tenantId: tenantA, purchaseOrderId: draft.id } }),
    );

    expect(removed.count).toBe(1);
    await owner.purchaseOrder.delete({ where: { id: draft.id } });
  });

  it('lets the application role cancel a draft order instead of deleting it', async () => {
    const cancelled = await asTenant(tenantA, (tx) =>
      tx.purchaseOrder.update({ where: { id: orderId }, data: { status: 'CANCELLED' } }),
    );

    expect(cancelled.status).toBe('CANCELLED');
  });
});
