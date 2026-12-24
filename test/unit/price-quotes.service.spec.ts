import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { PriceQuotesService } from '../../src/price-quotes/price-quotes.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const PRODUCT = '44444444-4444-7444-8444-444444444444';
const QUOTE = '77777777-7777-7777-8777-777777777777';

interface Tx {
  supplier: { findFirst: jest.Mock };
  product: { findFirst: jest.Mock };
  supplierPriceQuote: {
    create: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
}

function serviceWith(tx: Tx): { service: PriceQuotesService; audit: { record: jest.Mock } } {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return { service: new PriceQuotesService(tenantPrisma, audit as unknown as AuditService), audit };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: QUOTE,
    supplierId: SUPPLIER,
    productId: PRODUCT,
    unitCost: new Prisma.Decimal('18.2750'),
    quotedOn: new Date('2026-12-24T00:00:00.000Z'),
    validUntil: null,
    note: null,
    createdAt: new Date('2026-12-24T08:00:00Z'),
    supplier: { name: 'Nile Medical' },
    product: { name: 'Panadol' },
    ...overrides,
  };
}

function baseTx(overrides: Partial<Tx> = {}): Tx {
  return {
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Nile Medical' }) },
    product: { findFirst: jest.fn().mockResolvedValue({ id: PRODUCT, name: 'Panadol' }) },
    supplierPriceQuote: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(row()),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(row({ unitCost: new Prisma.Decimal('19.0000') })),
      delete: jest.fn().mockResolvedValue({ id: QUOTE }),
    },
    ...overrides,
  };
}

const body = {
  supplierId: SUPPLIER,
  productId: PRODUCT,
  unitCost: '18.2750',
  quotedOn: '2026-12-24',
};

describe('PriceQuotesService', () => {
  it('records a quote and writes the price into the audit line', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(TENANT, USER, body);

    expect(created).toMatchObject({ unitCost: '18.2750', supplierName: 'Nile Medical' });
    expect(tx.supplierPriceQuote.create).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT,
        supplierId: SUPPLIER,
        productId: PRODUCT,
        unitCost: new Prisma.Decimal('18.2750'),
        quotedOn: new Date('2026-12-24T00:00:00.000Z'),
        validUntil: null,
        note: null,
      },
      select: expect.any(Object),
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier_price_quote.created',
        entityId: QUOTE,
        metadata: { supplierName: 'Nile Medical', productName: 'Panadol', unitCost: '18.2750' },
      }),
      tx,
    );
  });

  it('refuses a supplier or product that is not in this pharmacy', async () => {
    const noSupplier = serviceWith(
      baseTx({ supplier: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noSupplier.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);

    const noProduct = serviceWith(
      baseTx({ product: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noProduct.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);
  });

  it('refuses a second quote for the same supplier, product and day', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const tx = baseTx({
      supplierPriceQuote: {
        create: jest.fn().mockRejectedValue(conflict),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toThrow(ConflictException);
  });

  it('lists cheapest first, which is the comparison', async () => {
    const tx = baseTx({
      supplierPriceQuote: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([row(), row({ id: 'second' })]),
        update: jest.fn(),
        delete: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT, { productId: PRODUCT });

    expect(rows).toHaveLength(2);
    expect(tx.supplierPriceQuote.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT, productId: PRODUCT },
      orderBy: [{ unitCost: 'asc' }, { quotedOn: 'desc' }],
      take: 50,
      select: expect.any(Object),
    });
  });

  it('picks the cheapest current quote per product and ignores expired ones', async () => {
    const tx = baseTx({
      supplierPriceQuote: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          row({ unitCost: new Prisma.Decimal('17.9000'), supplierId: 'supplier-two' }),
          row({ unitCost: new Prisma.Decimal('18.2750') }),
          row({
            id: 'second-product',
            productId: '88888888-8888-7888-8888-888888888888',
            product: { name: 'Augmentin' },
            unitCost: new Prisma.Decimal('52.1000'),
          }),
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const best = await service.best(TENANT);

    expect(best).toHaveLength(2);
    expect(best.map((entry) => entry.productName)).toEqual(['Augmentin', 'Panadol']);
    const panadol = best.find((entry) => entry.productName === 'Panadol');
    expect(panadol).toMatchObject({
      supplierId: 'supplier-two',
      unitCost: '17.9000',
      supplierCount: 2,
    });
    expect(tx.supplierPriceQuote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: TENANT,
          OR: [{ validUntil: null }, { validUntil: { gte: expect.any(Date) } }],
        },
        orderBy: [{ unitCost: 'asc' }, { quotedOn: 'desc' }],
      }),
    );
  });

  it('reports an empty buying list when nothing is quoted', async () => {
    const { service } = serviceWith(baseTx());

    expect(await service.best(TENANT)).toEqual([]);
  });

  it('records which fields changed on a correction, not the old price', async () => {
    const tx = baseTx({
      supplierPriceQuote: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row()),
        findMany: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ unitCost: new Prisma.Decimal('19.0000') })),
        delete: jest.fn(),
      },
    });
    const { service, audit } = serviceWith(tx);

    await service.update(TENANT, USER, QUOTE, { unitCost: '19.0000' });

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier_price_quote.updated',
        metadata: { changed: ['unitCost'] },
      }),
      tx,
    );
  });

  it('refuses to correct a quote that is not in this pharmacy', async () => {
    const tx = baseTx({
      supplierPriceQuote: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.update(TENANT, USER, QUOTE, { unitCost: '1.0000' })).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.remove(TENANT, USER, QUOTE)).rejects.toThrow(NotFoundException);
  });

  it('removes a quote and keeps its price in the audit log', async () => {
    const { service, audit } = serviceWith(baseTx());

    const removed = await service.remove(TENANT, USER, QUOTE);

    expect(removed.id).toBe(QUOTE);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier_price_quote.removed',
        metadata: { supplierName: 'Nile Medical', unitCost: '18.2750' },
      }),
      expect.anything(),
    );
  });
});
