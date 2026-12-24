import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * What suppliers say products cost: stored exactly, tenant-isolated, and answerable per product so the
 * same product can be compared across suppliers.
 *
 * The API that records a quote is a separate task; this suite pins the shape the money lives in and the
 * tenant boundary around it.
 */
describe('supplier price quotes (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let supplierOne: string;
  let supplierTwo: string;
  let productA: string;
  let productB: string;
  let quoteId: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Quotes A ${suffix}`, slug: `quotes-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Quotes B ${suffix}`, slug: `quotes-b-${suffix}` },
      })
    ).id;

    supplierOne = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Nile ${suffix}` } })
    ).id;
    supplierTwo = (
      await owner.supplier.create({ data: { tenantId: tenantA, name: `Ibn Sina ${suffix}` } })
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
    await owner.supplierPriceQuote.deleteMany({ where: { tenantId: tenants } });
    await owner.supplier.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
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

  it('stores a quote with exact money and its dates', async () => {
    const quote = await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.create({
        data: {
          tenantId: tenantA,
          supplierId: supplierOne,
          productId: productA,
          unitCost: '18.2750',
          quotedOn: new Date('2026-12-24T00:00:00.000Z'),
          validUntil: new Date('2027-01-31T00:00:00.000Z'),
          note: 'price holds until the end of January',
        },
      }),
    );

    quoteId = quote.id;
    expect(quote.unitCost.toFixed(4)).toBe('18.2750');
    expect(quote.quotedOn.toISOString().slice(0, 10)).toBe('2026-12-24');
    expect(quote.validUntil?.toISOString().slice(0, 10)).toBe('2027-01-31');
  });

  it('compares two suppliers on the same product', async () => {
    await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.create({
        data: {
          tenantId: tenantA,
          supplierId: supplierTwo,
          productId: productA,
          unitCost: '17.9000',
          quotedOn: new Date('2026-12-24T00:00:00.000Z'),
        },
      }),
    );

    const quotes = await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.findMany({
        where: { productId: productA },
        orderBy: { unitCost: 'asc' },
        select: { supplierId: true, unitCost: true },
      }),
    );

    expect(quotes.map((row) => row.supplierId)).toEqual([supplierTwo, supplierOne]);
    expect(quotes[0].unitCost.toFixed(4)).toBe('17.9000');
  });

  it('refuses a second quote for the same supplier, product and day', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPriceQuote.create({
          data: {
            tenantId: tenantA,
            supplierId: supplierOne,
            productId: productA,
            unitCost: '19.0000',
            quotedOn: new Date('2026-12-24T00:00:00.000Z'),
          },
        }),
      ),
    ).rejects.toThrow(/unique|constraint/i);
  });

  it('lets the same supplier quote again on a later day', async () => {
    const later = await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.create({
        data: {
          tenantId: tenantA,
          supplierId: supplierOne,
          productId: productA,
          unitCost: '19.0000',
          quotedOn: new Date('2027-01-02T00:00:00.000Z'),
        },
      }),
    );

    expect(later.unitCost.toFixed(4)).toBe('19.0000');
  });

  it('refuses a quote pointing at another tenant product', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPriceQuote.create({
          data: {
            tenantId: tenantA,
            supplierId: supplierOne,
            productId: productB,
            unitCost: '10.0000',
            quotedOn: new Date('2026-12-24T00:00:00.000Z'),
          },
        }),
      ),
    ).rejects.toThrow(/foreign key|constraint|row-level security/i);
  });

  it('refuses a quote written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.supplierPriceQuote.create({
          data: {
            tenantId: tenantB,
            supplierId: supplierOne,
            productId: productB,
            unitCost: '10.0000',
            quotedOn: new Date('2026-12-24T00:00:00.000Z'),
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('hides one tenant quotes from another', async () => {
    const quotes = await asTenant(tenantB, (tx) => tx.supplierPriceQuote.findMany());

    expect(quotes).toHaveLength(0);
  });

  it('lets the application role correct a quote that was entered wrongly', async () => {
    const corrected = await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.update({
        where: { id: quoteId },
        data: { note: 'corrected note' },
      }),
    );
    expect(corrected.note).toBe('corrected note');

    const removed = await asTenant(tenantA, (tx) =>
      tx.supplierPriceQuote.delete({ where: { id: quoteId } }),
    );
    expect(removed.id).toBe(quoteId);
  });
});
