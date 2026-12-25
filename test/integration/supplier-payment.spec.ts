import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Money paid to a supplier: stored exactly, isolated per pharmacy, and never deleted.
 *
 * The API that records a payment is a separate task. This suite pins the money, the rule that a payment must be
 * for something, the tenant boundary, and the fact that the application role cannot remove a payment.
 */
describe('supplier payments (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let supplierA: string;
  let supplierB: string;
  let productB: string;
  let invoiceA: string;
  let paymentId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Payments A ${suffix}`, slug: `payments-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Payments B ${suffix}`, slug: `payments-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    supplierA = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierB = (
      await owner.supplier.create({ data: { tenantId: tenantB, name: `Nile ${suffix}` } })
    ).id;
    productB = (
      await owner.product.create({
        data: { tenantId: tenantB, name: `Panadol B ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    invoiceA = (
      await owner.purchaseInvoice.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          supplierId: supplierA,
          invoiceNumber: `INV-${suffix}`,
          invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
          subtotal: '228.44',
          total: '228.44',
        },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.supplierPaymentAllocation.deleteMany({ where: { tenantId: tenants } });
    await owner.supplierPayment.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoiceLine.deleteMany({ where: { tenantId: tenants } });
    await owner.purchaseInvoice.deleteMany({ where: { tenantId: tenants } });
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

  it('stores a payment with exact money and its date', async () => {
    const payment = await asTenant(tenantA, (tx) =>
      tx.supplierPayment.create({
        data: {
          tenantId: tenantA,
          supplierId: supplierA,
          purchaseInvoiceId: invoiceA,
          amount: '228.44',
          paidOn: new Date('2026-12-24T00:00:00.000Z'),
          method: 'bank transfer',
          reference: `TRF-${suffix}`,
          note: 'paid in full',
        },
      }),
    );

    paymentId = payment.id;
    expect(payment.amount.toFixed(2)).toBe('228.44');
    expect(payment.paidOn.toISOString().slice(0, 10)).toBe('2026-12-24');
    expect(payment.method).toBe('bank transfer');
  });

  it('adds up what was paid against one invoice', async () => {
    await asTenant(tenantA, (tx) =>
      tx.supplierPayment.create({
        data: {
          tenantId: tenantA,
          supplierId: supplierA,
          purchaseInvoiceId: invoiceA,
          amount: '100.00',
          paidOn: new Date('2026-12-25T00:00:00.000Z'),
          method: 'cash',
        },
      }),
    );

    const totals = await asTenant(tenantA, (tx) =>
      tx.supplierPayment.aggregate({
        where: { purchaseInvoiceId: invoiceA },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    );

    expect(totals._count._all).toBe(2);
    expect((totals._sum.amount ?? new Prisma.Decimal(0)).toString()).toBe('328.44');
  });

  it('refuses a payment of nothing', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPayment.create({
          data: {
            tenantId: tenantA,
            supplierId: supplierA,
            amount: '0.00',
            paidOn: new Date('2026-12-24T00:00:00.000Z'),
            method: 'cash',
          },
        }),
      ),
    ).rejects.toThrow(/constraint|check/i);
  });

  it('refuses a payment pointing at another tenant invoice', async () => {
    const invoiceB = await owner.purchaseInvoice.create({
      data: {
        tenantId: tenantB,
        branchId: (
          await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
        ).id,
        supplierId: supplierB,
        invoiceNumber: `INV-${suffix}`,
        invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
        subtotal: '10.00',
        total: '10.00',
      },
    });

    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPayment.create({
          data: {
            tenantId: tenantA,
            supplierId: supplierA,
            purchaseInvoiceId: invoiceB.id,
            amount: '10.00',
            paidOn: new Date('2026-12-24T00:00:00.000Z'),
            method: 'cash',
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);

    await owner.purchaseInvoice.delete({ where: { id: invoiceB.id } });
    await owner.branch.deleteMany({ where: { tenantId: tenantB } });
    await owner.product.delete({ where: { id: productB } });
  });

  it('refuses a payment written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPayment.create({
          data: {
            tenantId: tenantB,
            supplierId: supplierB,
            amount: '10.00',
            paidOn: new Date('2026-12-24T00:00:00.000Z'),
            method: 'cash',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('hides one tenant payments from another', async () => {
    const payments = await asTenant(tenantB, (tx) => tx.supplierPayment.findMany());

    expect(payments).toHaveLength(0);
  });

  it('does not let the application role delete a payment', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.supplierPayment.delete({ where: { id: paymentId } })),
    ).rejects.toThrow(/permission denied|denied/i);
  });
});
