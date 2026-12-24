import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * The supplier's invoice: the money record of what arrived, stored exactly, isolated per pharmacy, and never
 * deleted.
 *
 * The API that records an invoice is a separate task. This suite pins the shape the money lives in, the rule
 * that a supplier's number is unique inside one pharmacy rather than across the system, and the fact that the
 * application role cannot remove an invoice or a line.
 */
describe('purchase invoices (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let supplierA: string;
  let supplierB: string;
  let productA: string;
  let productB: string;
  let invoiceId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Invoices A ${suffix}`, slug: `invoices-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Invoices B ${suffix}`, slug: `invoices-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    supplierA = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierB = (
      await owner.supplier.create({ data: { tenantId: tenantB, name: `Nile ${suffix}` } })
    ).id;
    productA = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    productB = (
      await owner.product.create({
        data: { tenantId: tenantB, name: `Panadol B ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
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

  it('stores an invoice with exact money and its lines', async () => {
    const { invoice, lines } = await asTenant(tenantA, async (tx) => {
      const created = await tx.purchaseInvoice.create({
        data: {
          tenantId: tenantA,
          branchId: branchA,
          supplierId: supplierA,
          invoiceNumber: `INV-${suffix}`,
          invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
          dueDate: new Date('2027-01-23T00:00:00.000Z'),
          subtotal: '228.44',
          discountTotal: '8.44',
          taxTotal: '33.00',
          total: '253.00',
          note: 'delivered in two crates',
        },
      });

      await tx.purchaseInvoiceLine.create({
        data: {
          tenantId: tenantA,
          purchaseInvoiceId: created.id,
          productId: productA,
          quantity: '12.500',
          unitCost: '18.2750',
          lineTotal: '228.44',
        },
      });

      const rows = await tx.purchaseInvoiceLine.findMany({
        where: { purchaseInvoiceId: created.id },
      });
      return { invoice: created, lines: rows };
    });

    invoiceId = invoice.id;
    expect(invoice.total.toFixed(2)).toBe('253.00');
    expect(invoice.subtotal.toFixed(2)).toBe('228.44');
    expect(invoice.discountTotal.toFixed(2)).toBe('8.44');
    expect(invoice.taxTotal.toFixed(2)).toBe('33.00');
    expect(invoice.invoiceDate.toISOString().slice(0, 10)).toBe('2026-12-24');
    expect(invoice.dueDate?.toISOString().slice(0, 10)).toBe('2027-01-23');
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity.toFixed(3)).toBe('12.500');
    expect(lines[0].unitCost.toFixed(4)).toBe('18.2750');
  });

  it('refuses the same invoice number twice from the same supplier', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseInvoice.create({
          data: {
            tenantId: tenantA,
            branchId: branchA,
            supplierId: supplierA,
            invoiceNumber: `INV-${suffix}`,
            invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
            subtotal: '10.00',
            total: '10.00',
          },
        }),
      ),
    ).rejects.toThrow(/unique|constraint/i);
  });

  it('lets another pharmacy record the same supplier invoice number', async () => {
    const other = await asTenant(tenantB, (tx) =>
      tx.purchaseInvoice.create({
        data: {
          tenantId: tenantB,
          branchId: branchB,
          supplierId: supplierB,
          invoiceNumber: `INV-${suffix}`,
          invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
          subtotal: '99.99',
          total: '99.99',
        },
      }),
    );

    expect(other.invoiceNumber).toBe(`INV-${suffix}`);
    await owner.purchaseInvoice.delete({ where: { id: other.id } });
  });

  it('refuses an invoice pointing at another tenant branch or product', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseInvoice.create({
          data: {
            tenantId: tenantA,
            branchId: branchB,
            supplierId: supplierA,
            invoiceNumber: `INV-BRANCH-${suffix}`,
            invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
            subtotal: '1.00',
            total: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);

    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseInvoiceLine.create({
          data: {
            tenantId: tenantA,
            purchaseInvoiceId: invoiceId,
            productId: productB,
            quantity: '1.000',
            unitCost: '1.0000',
            lineTotal: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);
  });

  it('refuses an invoice written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseInvoice.create({
          data: {
            tenantId: tenantB,
            branchId: branchB,
            supplierId: supplierB,
            invoiceNumber: `INV-WRONG-${suffix}`,
            invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
            subtotal: '1.00',
            total: '1.00',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('hides one tenant invoices from another', async () => {
    const invoices = await asTenant(tenantB, (tx) => tx.purchaseInvoice.findMany());
    const lines = await asTenant(tenantB, (tx) => tx.purchaseInvoiceLine.findMany());

    expect(invoices).toHaveLength(0);
    expect(lines).toHaveLength(0);
  });

  it('does not let the application role delete an invoice or a line', async () => {
    await expect(
      asTenant(tenantA, (tx) => tx.purchaseInvoice.delete({ where: { id: invoiceId } })),
    ).rejects.toThrow(/permission denied|denied/i);

    await expect(
      asTenant(tenantA, (tx) =>
        tx.purchaseInvoiceLine.deleteMany({ where: { tenantId: tenantA } }),
      ),
    ).rejects.toThrow(/permission denied|denied/i);
  });
});
