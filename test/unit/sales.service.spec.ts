import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { SalesService } from '../../src/sales/sales.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const BRANCH = 'branch-1';
const PRODUCT = '11111111-1111-7111-8111-111111111111';
const OTHER = '22222222-2222-7222-8222-222222222222';

function serviceWith(tx: Record<string, unknown>): {
  service: SalesService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return { service: new SalesService(tenantPrisma, audit as unknown as AuditService), audit };
}

function baseTx(overrides: Record<string, unknown> = {}) {
  return {
    branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH }) },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ name: 'Mona Hassan' }),
    },
    product: {
      findMany: jest.fn().mockResolvedValue([
        { id: PRODUCT, name: 'Panadol', sellPrice: new Prisma.Decimal('27.3500'), isActive: true },
        { id: OTHER, name: 'Brufen', sellPrice: new Prisma.Decimal('10.0000'), isActive: true },
      ]),
    },
    sale: {
      create: jest.fn().mockResolvedValue({
        id: 'sale-1',
        status: 'COMPLETED',
        createdAt: new Date('2026-12-21T12:00:00Z'),
      }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    saleLine: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    salePayment: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    stockItem: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({ quantity: new Prisma.Decimal('5.000') }),
    },
    stockBatch: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    stockMovement: {
      create: jest.fn().mockResolvedValue({ id: 'movement-1' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

describe('SalesService', () => {
  it('prices the line from the product, not from the request', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    const sale = await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: PRODUCT, quantity: '2', unitPrice: '0.0100' }],
    });

    expect(sale.lines[0].unitPrice).toBe('27.3500');
    expect(sale.subtotal).toBe('54.70');
    expect(sale.total).toBe('54.70');
  });

  it('subtracts a line discount from the line total', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    const sale = await service.create(TENANT, USER, BRANCH, {
      lines: [
        { productId: PRODUCT, quantity: '1', discount: '2.35' },
        { productId: OTHER, quantity: '0.333' },
      ],
    });

    expect(sale.lines[0].lineTotal).toBe('25.00');
    // 0.333 x 10.0000 = 3.33 exactly at two places.
    expect(sale.lines[1].lineTotal).toBe('3.33');
    expect(sale.subtotal).toBe('30.68');
    expect(sale.discountTotal).toBe('2.35');
    expect(sale.total).toBe('28.33');
  });

  it('rounds a half cent up, not to the nearest even cent', async () => {
    const CHEAP = '33333333-3333-7333-8333-333333333333';
    const tx = baseTx({
      product: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: CHEAP, name: 'Gauze', sellPrice: new Prisma.Decimal('0.6700'), isActive: true },
          ]),
      },
    });
    const { service } = serviceWith(tx);

    const sale = await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: CHEAP, quantity: '1.5' }],
    });

    // 1.5 x 0.6700 = 1.005 exactly; half up gives 1.01 where rounding to even would give 1.00.
    expect(sale.lines[0].lineTotal).toBe('1.01');
    expect(sale.total).toBe('1.01');
  });

  it('records the sale, its lines and one movement per line', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    await service.create(TENANT, USER, BRANCH, {
      lines: [
        { productId: PRODUCT, quantity: '2' },
        { productId: OTHER, quantity: '1' },
      ],
    });

    expect(tx.saleLine.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ saleId: 'sale-1', productId: PRODUCT }),
        expect.objectContaining({ saleId: 'sale-1', productId: OTHER }),
      ]),
    });
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(2);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: PRODUCT,
        quantityDelta: expect.any(Prisma.Decimal),
        reason: 'SALE',
        referenceType: 'sale',
        referenceId: 'sale-1',
      }),
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'sale.created', entityType: 'sale', entityId: 'sale-1' }),
      tx,
    );
  });

  it('records how the counter was paid, one row per tender', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    const sale = await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: PRODUCT, quantity: '1' }],
      payments: [
        { method: 'CASH', amount: '20.00' },
        { method: 'CARD', amount: '7.35' },
      ],
    });

    expect(tx.salePayment.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ saleId: 'sale-1', method: 'CASH' }),
        expect.objectContaining({ saleId: 'sale-1', method: 'CARD' }),
      ],
    });
    expect(sale.payments).toEqual([
      { method: 'CASH', amount: '20.00' },
      { method: 'CARD', amount: '7.35' },
    ]);
  });

  it('refuses payments that do not add up to the sale', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, {
        lines: [{ productId: PRODUCT, quantity: '1' }],
        payments: [{ method: 'CASH', amount: '20.00' }],
      }),
    ).rejects.toThrow(/Payments add up to 20.00, and the sale is 27.35/);

    expect(tx.salePayment.createMany).not.toHaveBeenCalled();
  });

  it('writes no payment when the counter did not say how it was paid', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    const sale = await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: PRODUCT, quantity: '1' }],
    });

    expect(tx.salePayment.createMany).not.toHaveBeenCalled();
    expect(sale.payments).toEqual([]);
  });

  it('records the tender on a sale that had none', async () => {
    const tx = baseTx({
      sale: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'sale-1',
            status: 'COMPLETED',
            total: new Prisma.Decimal('27.35'),
            payments: [],
          })
          .mockResolvedValue({
            id: 'sale-1',
            branchId: BRANCH,
            customerId: null,
            customer: null,
            status: 'COMPLETED',
            subtotal: new Prisma.Decimal('27.35'),
            discountTotal: new Prisma.Decimal('0'),
            total: new Prisma.Decimal('27.35'),
            createdAt: new Date('2026-12-21T12:00:00Z'),
            lines: [
              {
                productId: PRODUCT,
                quantity: new Prisma.Decimal('1.000'),
                unitPrice: new Prisma.Decimal('27.3500'),
                discount: new Prisma.Decimal('0'),
                lineTotal: new Prisma.Decimal('27.35'),
                product: { name: 'Panadol' },
              },
            ],
            payments: [{ method: 'CASH', amount: new Prisma.Decimal('27.35') }],
          }),
        create: jest.fn(),
        findMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const sale = await service.recordPayments(TENANT, USER, BRANCH, 'sale-1', {
      payments: [{ method: 'CASH', amount: '27.35' }],
    });

    expect(tx.salePayment.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ saleId: 'sale-1', method: 'CASH' })],
    });
    expect(sale.payments).toEqual([{ method: 'CASH', amount: '27.35' }]);
  });

  it('refuses to pay a sale twice, or to pay it short', async () => {
    const paid = baseTx({
      sale: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sale-1',
          status: 'COMPLETED',
          total: new Prisma.Decimal('27.35'),
          payments: [{ id: 'payment-1' }],
        }),
        create: jest.fn(),
        findMany: jest.fn(),
      },
    });
    await expect(
      serviceWith(paid).service.recordPayments(TENANT, USER, BRANCH, 'sale-1', {
        payments: [{ method: 'CASH', amount: '27.35' }],
      }),
    ).rejects.toThrow(/This sale already records how it was paid/);

    const short = baseTx({
      sale: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sale-1',
          status: 'COMPLETED',
          total: new Prisma.Decimal('27.35'),
          payments: [],
        }),
        create: jest.fn(),
        findMany: jest.fn(),
      },
    });
    await expect(
      serviceWith(short).service.recordPayments(TENANT, USER, BRANCH, 'sale-1', {
        payments: [{ method: 'CASH', amount: '20.00' }],
      }),
    ).rejects.toThrow(/Payments add up to 20.00, and the sale is 27.35/);

    const voided = baseTx({
      sale: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sale-1',
          status: 'VOIDED',
          total: new Prisma.Decimal('27.35'),
          payments: [],
        }),
        create: jest.fn(),
        findMany: jest.fn(),
      },
    });
    await expect(
      serviceWith(voided).service.recordPayments(TENANT, USER, BRANCH, 'sale-1', {
        payments: [{ method: 'CASH', amount: '27.35' }],
      }),
    ).rejects.toThrow(/A voided sale cannot be paid/);
  });

  it('writes one movement per batch, in the order the shelf gave them', async () => {
    const tx = baseTx({
      stockBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'batch-1', quantity: new Prisma.Decimal('1.000') },
          { id: 'batch-2', quantity: new Prisma.Decimal('5.000') },
        ]),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service } = serviceWith(tx);

    await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: PRODUCT, quantity: '3' }],
    });

    const calls = (tx.stockMovement.create as jest.Mock).mock.calls.map(
      (call) => call[0].data as { batchId: string | null; quantityDelta: Prisma.Decimal },
    );
    expect(calls).toEqual([
      expect.objectContaining({ batchId: 'batch-1', quantityDelta: new Prisma.Decimal('-1.000') }),
      expect.objectContaining({ batchId: 'batch-2', quantityDelta: new Prisma.Decimal('-2.000') }),
    ]);
  });

  it('sells no batch whose expiry day has passed, and takes the next one instead', async () => {
    const tx = baseTx({
      stockItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ quantity: new Prisma.Decimal('14.000') }),
      },
      stockBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'batch-old',
            quantity: new Prisma.Decimal('10.000'),
            expiryDate: new Date('2020-01-31T00:00:00.000Z'),
          },
          {
            id: 'batch-good',
            quantity: new Prisma.Decimal('4.000'),
            expiryDate: new Date('2030-06-30T00:00:00.000Z'),
          },
        ]),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service } = serviceWith(tx);

    await service.create(TENANT, USER, BRANCH, {
      lines: [{ productId: PRODUCT, quantity: '1' }],
    });

    const calls = (tx.stockMovement.create as jest.Mock).mock.calls.map(
      (call) => call[0].data as { batchId: string | null },
    );
    expect(calls).toEqual([expect.objectContaining({ batchId: 'batch-good' })]);
  });

  it('says the stock has expired, naming the batch and its date, rather than that the shelf is short', async () => {
    const tx = baseTx({
      stockItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ quantity: new Prisma.Decimal('10.000') }),
      },
      stockBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'batch-old',
            batchNumber: 'OLD',
            quantity: new Prisma.Decimal('10.000'),
            expiryDate: new Date('2020-01-31T00:00:00.000Z'),
          },
        ]),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, {
        lines: [{ productId: PRODUCT, quantity: '2' }],
      }),
    ).rejects.toThrow(
      /Not enough usable stock of Panadol: 0\.000 usable, 10\.000 expired \(batch OLD expired on 2020-01-31\), 2\.000 requested/,
    );

    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('refuses a batch the operator named when that batch has expired', async () => {
    const tx = baseTx({
      stockBatch: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'batch-old',
          batchNumber: 'OLD',
          quantity: new Prisma.Decimal('10.000'),
          expiryDate: new Date('2020-01-31T00:00:00.000Z'),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, {
        lines: [
          { productId: PRODUCT, quantity: '1', batchId: '44444444-4444-7444-8444-444444444444' },
        ],
      }),
    ).rejects.toThrow(/Batch OLD expired on 2020-01-31 and cannot be sold/);
  });

  it('uses the batch the operator named, and refuses it when the batch is not there', async () => {
    const missing = baseTx();
    const first = serviceWith(missing);
    await expect(
      first.service.create(TENANT, USER, BRANCH, {
        lines: [
          { productId: PRODUCT, quantity: '1', batchId: '33333333-3333-7333-8333-333333333333' },
        ],
      }),
    ).rejects.toThrow(/is not a batch of Panadol/);

    const named = baseTx({
      stockBatch: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: 'batch-9',
          batchNumber: 'B9',
          quantity: new Prisma.Decimal('4.000'),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const second = serviceWith(named);
    await second.service.create(TENANT, USER, BRANCH, {
      lines: [
        { productId: PRODUCT, quantity: '2', batchId: '33333333-3333-7333-8333-333333333333' },
      ],
    });

    const calls = (named.stockMovement.create as jest.Mock).mock.calls.map(
      (call) => call[0].data as { batchId: string | null },
    );
    expect(calls).toEqual([expect.objectContaining({ batchId: 'batch-9' })]);
  });

  it('takes stock with one conditional update that cannot go negative', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    await service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '2' }] });

    expect(tx.stockItem.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        branchId: BRANCH,
        productId: PRODUCT,
        quantity: { gte: expect.any(Prisma.Decimal) },
      },
      data: { quantity: { decrement: expect.any(Prisma.Decimal) } },
    });
  });

  it('refuses the sale when the stock is gone and says how much is left', async () => {
    const tx = baseTx({
      stockItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn().mockResolvedValue({ quantity: new Prisma.Decimal('1.000') }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '2' }] }),
    ).rejects.toThrow(/Not enough stock of Panadol: 1.000 on hand, 2.000 requested/);
  });

  it('refuses the sale when the branch never had the product', async () => {
    const tx = baseTx({
      stockItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn().mockResolvedValue(null),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '1' }] }),
    ).rejects.toThrow(ConflictException);
  });

  it('takes stock in a fixed product order so two carts cannot deadlock', async () => {
    const order: string[] = [];
    const tx = baseTx({
      stockItem: {
        updateMany: jest.fn().mockImplementation(({ where }: { where: { productId: string } }) => {
          order.push(where.productId);
          return Promise.resolve({ count: 1 });
        }),
        findUnique: jest.fn().mockResolvedValue({ quantity: new Prisma.Decimal('5') }),
      },
    });
    const { service } = serviceWith(tx);

    await service.create(TENANT, USER, BRANCH, {
      lines: [
        { productId: OTHER, quantity: '1' },
        { productId: PRODUCT, quantity: '1' },
      ],
    });

    expect(order).toEqual([PRODUCT, OTHER]);
  });

  it('refuses a discount larger than the line', async () => {
    const { service } = serviceWith(baseTx());

    await expect(
      service.create(TENANT, USER, BRANCH, {
        lines: [{ productId: OTHER, quantity: '1', discount: '10.01' }],
      }),
    ).rejects.toThrow(/larger than the line value/);
  });

  it('refuses a product that is no longer sold', async () => {
    const tx = baseTx({
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: PRODUCT,
            name: 'Panadol',
            sellPrice: new Prisma.Decimal('27.35'),
            isActive: false,
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '1' }] }),
    ).rejects.toThrow(/no longer sold/);
  });

  it('refuses a product that is not in this pharmacy', async () => {
    const tx = baseTx({ product: { findMany: jest.fn().mockResolvedValue([]) } });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '1' }] }),
    ).rejects.toThrow(NotFoundException);
  });

  it('refuses a branch that is not in this pharmacy', async () => {
    const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
    const { service } = serviceWith(tx);

    await expect(
      service.create(TENANT, USER, BRANCH, { lines: [{ productId: PRODUCT, quantity: '1' }] }),
    ).rejects.toThrow(NotFoundException);
  });

  describe('list', () => {
    it('returns the newest sales with their line counts', async () => {
      const tx = baseTx({
        sale: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'sale-2',
              branchId: BRANCH,
              status: 'COMPLETED',
              subtotal: new Prisma.Decimal('30.68'),
              discountTotal: new Prisma.Decimal('2.35'),
              total: new Prisma.Decimal('28.33'),
              createdAt: new Date('2026-12-21T18:00:00Z'),
              _count: { lines: 2 },
            },
          ]),
          create: jest.fn(),
          findFirst: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const sales = await service.list(TENANT, BRANCH, {});

      expect(sales).toEqual([
        {
          id: 'sale-2',
          branchId: BRANCH,
          status: 'COMPLETED',
          subtotal: '30.68',
          discountTotal: '2.35',
          total: '28.33',
          createdAt: new Date('2026-12-21T18:00:00Z'),
          lineCount: 2,
        },
      ]);
      expect(tx.sale.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' }, take: 50 }),
      );
    });

    it('filters by the Cairo day the caller named', async () => {
      const tx = baseTx();
      const { service } = serviceWith(tx);

      await service.list(TENANT, BRANCH, { from: '2026-12-21', to: '2026-12-21' });

      const args = (tx.sale.findMany as jest.Mock).mock.calls[0][0];
      expect(args.where.createdAt.gte.toISOString()).toBe('2026-12-20T22:00:00.000Z');
      expect(args.where.createdAt.lt.toISOString()).toBe('2026-12-21T22:00:00.000Z');
    });

    it('does not filter when no window is given', async () => {
      const tx = baseTx();
      const { service } = serviceWith(tx);

      await service.list(TENANT, BRANCH, {});

      const args = (tx.sale.findMany as jest.Mock).mock.calls[0][0];
      expect(args.where).toEqual({ tenantId: TENANT, branchId: BRANCH });
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const { service } = serviceWith(tx);

      await expect(service.list(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('get', () => {
    it('returns one sale with its lines and product names', async () => {
      const tx = baseTx({
        sale: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'sale-2',
            branchId: BRANCH,
            status: 'COMPLETED',
            subtotal: new Prisma.Decimal('54.70'),
            discountTotal: new Prisma.Decimal('0'),
            total: new Prisma.Decimal('54.70'),
            createdAt: new Date('2026-12-21T18:00:00Z'),
            lines: [
              {
                productId: PRODUCT,
                quantity: new Prisma.Decimal('2'),
                unitPrice: new Prisma.Decimal('27.35'),
                discount: new Prisma.Decimal('0'),
                lineTotal: new Prisma.Decimal('54.70'),
                product: { name: 'Panadol' },
              },
            ],
          }),
          create: jest.fn(),
          findMany: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const sale = await service.get(TENANT, BRANCH, 'sale-2');

      expect(sale.total).toBe('54.70');
      expect(sale.lines[0]).toEqual({
        productId: PRODUCT,
        productName: 'Panadol',
        quantity: '2.000',
        unitPrice: '27.3500',
        discount: '0.00',
        lineTotal: '54.70',
      });
    });

    it('refuses a sale that is not in this branch', async () => {
      const { service } = serviceWith(baseTx());

      await expect(service.get(TENANT, BRANCH, 'sale-9')).rejects.toThrow(NotFoundException);
    });
  });

  describe('summary', () => {
    function summaryTx(aggregate: jest.Mock) {
      return baseTx({
        sale: { aggregate, create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
      });
    }

    it('returns the count and the money of the window', async () => {
      const aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 3 },
        _sum: {
          subtotal: new Prisma.Decimal('120.50'),
          discountTotal: new Prisma.Decimal('5.25'),
          total: new Prisma.Decimal('115.25'),
        },
      });
      const { service } = serviceWith(summaryTx(aggregate));

      const summary = await service.summary(TENANT, BRANCH, {
        from: '2026-12-21',
        to: '2026-12-21',
      });

      expect(summary).toEqual({
        count: 3,
        gross: '120.50',
        discounts: '5.25',
        net: '115.25',
        from: new Date('2026-12-20T22:00:00.000Z'),
        until: new Date('2026-12-21T22:00:00.000Z'),
      });
    });

    it('counts only completed sales', async () => {
      const aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 0 },
        _sum: { subtotal: null, discountTotal: null, total: null },
      });
      const { service } = serviceWith(summaryTx(aggregate));

      await service.summary(TENANT, BRANCH, {});

      expect(aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: TENANT, branchId: BRANCH, status: 'COMPLETED' },
        }),
      );
    });

    it('reports zero rather than nothing when there were no sales', async () => {
      const aggregate = jest.fn().mockResolvedValue({
        _count: { _all: 0 },
        _sum: { subtotal: null, discountTotal: null, total: null },
      });
      const { service } = serviceWith(summaryTx(aggregate));

      const summary = await service.summary(TENANT, BRANCH, {});

      expect(summary).toMatchObject({ count: 0, gross: '0.00', discounts: '0.00', net: '0.00' });
      expect(summary.from).toBeNull();
      expect(summary.until).toBeNull();
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const { service } = serviceWith(tx);

      await expect(service.summary(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('byProduct', () => {
    function byProductTx(groupBy: jest.Mock, findMany: jest.Mock) {
      return baseTx({
        saleLine: { createMany: jest.fn(), groupBy },
        product: { findMany },
      });
    }

    it('sums what each product sold and reads the names', async () => {
      const groupBy = jest.fn().mockResolvedValue([
        {
          productId: PRODUCT,
          _sum: {
            quantity: new Prisma.Decimal('3.5'),
            discount: new Prisma.Decimal('1.00'),
            lineTotal: new Prisma.Decimal('94.72'),
          },
          _count: { _all: 2 },
        },
      ]);
      const findMany = jest.fn().mockResolvedValue([{ id: PRODUCT, name: 'Panadol' }]);
      const { service } = serviceWith(byProductTx(groupBy, findMany));

      const rows = await service.byProduct(TENANT, BRANCH, {
        from: '2026-12-21',
        to: '2026-12-21',
      });

      expect(rows).toEqual([
        {
          productId: PRODUCT,
          productName: 'Panadol',
          quantitySold: '3.500',
          gross: '95.72',
          discounts: '1.00',
          net: '94.72',
          lineCount: 2,
        },
      ]);
      const args = groupBy.mock.calls[0][0];
      expect(args.where.sale).toEqual({
        branchId: BRANCH,
        status: 'COMPLETED',
        createdAt: {
          gte: new Date('2026-12-20T22:00:00.000Z'),
          lt: new Date('2026-12-21T22:00:00.000Z'),
        },
      });
    });

    it('returns nothing, and asks for no names, when nothing sold', async () => {
      const groupBy = jest.fn().mockResolvedValue([]);
      const findMany = jest.fn();
      const { service } = serviceWith(byProductTx(groupBy, findMany));

      expect(await service.byProduct(TENANT, BRANCH, {})).toEqual([]);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('reports zero rather than null for a product with no discount', async () => {
      const groupBy = jest.fn().mockResolvedValue([
        {
          productId: PRODUCT,
          _sum: {
            quantity: new Prisma.Decimal('1'),
            discount: null,
            lineTotal: new Prisma.Decimal('10.00'),
          },
          _count: { _all: 1 },
        },
      ]);
      const findMany = jest.fn().mockResolvedValue([{ id: PRODUCT, name: 'Panadol' }]);
      const { service } = serviceWith(byProductTx(groupBy, findMany));

      const rows = await service.byProduct(TENANT, BRANCH, {});

      expect(rows[0]).toMatchObject({ discounts: '0.00', gross: '10.00', net: '10.00' });
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const { service } = serviceWith(tx);

      await expect(service.byProduct(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('byDay', () => {
    function byDayTx(queryRaw: jest.Mock) {
      return baseTx({ $queryRaw: queryRaw });
    }

    it('returns one row per day with the money as strings', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        { day: '2026-12-22', count: 4, gross: '120.50', discounts: '5.25', net: '115.25' },
        { day: '2026-12-21', count: 1, gross: '10.00', discounts: '0.00', net: '10.00' },
      ]);
      const { service } = serviceWith(byDayTx(queryRaw));

      const rows = await service.byDay(TENANT, BRANCH, { from: '2026-12-21', to: '2026-12-22' });

      expect(rows).toEqual([
        { day: '2026-12-22', count: 4, gross: '120.50', discounts: '5.25', net: '115.25' },
        { day: '2026-12-21', count: 1, gross: '10.00', discounts: '0.00', net: '10.00' },
      ]);
    });

    it('covers the last thirty Cairo days when no window is given', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const { service } = serviceWith(byDayTx(queryRaw));

      await service.byDay(TENANT, BRANCH, {});

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      const from = values[3] as Date;
      const until = values[4] as Date;
      const days = (until.getTime() - from.getTime()) / 86400000;

      expect(days).toBe(30);
      expect(from.getUTCHours()).toBe(22);
    });

    it('uses the window the caller gave', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const { service } = serviceWith(byDayTx(queryRaw));

      await service.byDay(TENANT, BRANCH, { from: '2026-12-21', to: '2026-12-21' });

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect((values[3] as Date).toISOString()).toBe('2026-12-20T22:00:00.000Z');
      expect((values[4] as Date).toISOString()).toBe('2026-12-21T22:00:00.000Z');
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const { service } = serviceWith(tx);

      await expect(service.byDay(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('the customer on a sale', () => {
    it('stores the customer and returns their name', async () => {
      const tx = baseTx();
      const { service } = serviceWith(tx);

      const sale = await service.create(TENANT, USER, BRANCH, {
        lines: [{ productId: PRODUCT, quantity: '1' }],
        customerId: '33333333-3333-7333-8333-333333333333',
      });

      expect(sale.customerId).toBe('33333333-3333-7333-8333-333333333333');
      expect(sale.customerName).toBe('Mona Hassan');
      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ customerId: '33333333-3333-7333-8333-333333333333' }),
        }),
      );
    });

    it('leaves a walk-in sale with no customer', async () => {
      const tx = baseTx();
      const { service } = serviceWith(tx);

      const sale = await service.create(TENANT, USER, BRANCH, {
        lines: [{ productId: PRODUCT, quantity: '1' }],
      });

      expect(sale.customerId).toBeNull();
      expect(sale.customerName).toBeNull();
    });

    it('refuses a customer that is not in this pharmacy', async () => {
      const tx = baseTx({ customer: { findFirst: jest.fn().mockResolvedValue(null) } });
      const { service } = serviceWith(tx);

      await expect(
        service.create(TENANT, USER, BRANCH, {
          lines: [{ productId: PRODUCT, quantity: '1' }],
          customerId: '33333333-3333-7333-8333-333333333333',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('byCustomer', () => {
    function byCustomerTx(findMany: jest.Mock, customer: unknown = { id: 'customer-1' }) {
      return baseTx({
        customer: { findFirst: jest.fn().mockResolvedValue(customer) },
        sale: { findMany, create: jest.fn(), findFirst: jest.fn(), aggregate: jest.fn() },
      });
    }

    it('returns what one customer bought, with the branch name', async () => {
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'sale-2',
          branchId: BRANCH,
          status: 'COMPLETED',
          subtotal: new Prisma.Decimal('54.70'),
          discountTotal: new Prisma.Decimal('0'),
          total: new Prisma.Decimal('54.70'),
          createdAt: new Date('2026-12-22T09:00:00Z'),
          branch: { name: 'Main' },
          _count: { lines: 1 },
        },
      ]);
      const { service } = serviceWith(byCustomerTx(findMany));

      const rows = await service.byCustomer(TENANT, 'customer-1', {});

      expect(rows).toEqual([
        {
          id: 'sale-2',
          branchId: BRANCH,
          branchName: 'Main',
          status: 'COMPLETED',
          subtotal: '54.70',
          discountTotal: '0.00',
          total: '54.70',
          createdAt: new Date('2026-12-22T09:00:00Z'),
          lineCount: 1,
        },
      ]);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: TENANT, customerId: 'customer-1', status: 'COMPLETED' },
          orderBy: { createdAt: 'desc' },
        }),
      );
    });

    it('applies the window the caller gave', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const { service } = serviceWith(byCustomerTx(findMany));

      await service.byCustomer(TENANT, 'customer-1', { from: '2026-12-22', to: '2026-12-22' });

      const args = findMany.mock.calls[0][0];
      expect(args.where.createdAt.gte.toISOString()).toBe('2026-12-21T22:00:00.000Z');
      expect(args.where.createdAt.lt.toISOString()).toBe('2026-12-22T22:00:00.000Z');
    });

    it('refuses a customer that is not in this pharmacy', async () => {
      const { service } = serviceWith(byCustomerTx(jest.fn(), null));

      await expect(service.byCustomer(TENANT, 'customer-9', {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('voiding a sale', () => {
    function voidTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        sale: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'sale-1',
            status: 'COMPLETED',
            total: new Prisma.Decimal('29.00'),
            lines: [{ productId: PRODUCT, quantity: new Prisma.Decimal('1.000') }],
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn(),
          findMany: jest.fn(),
        },
        stockItem: {
          upsert: jest.fn().mockResolvedValue({ id: 'item-1' }),
          updateMany: jest.fn(),
          findUnique: jest.fn(),
        },
        ...overrides,
      });
    }

    it('marks the sale voided, puts the stock back and audits it', async () => {
      const tx = voidTx({
        sale: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'sale-1',
              status: 'COMPLETED',
              total: new Prisma.Decimal('29.00'),
              lines: [{ productId: PRODUCT, quantity: new Prisma.Decimal('1.000') }],
            })
            .mockResolvedValueOnce({
              id: 'sale-1',
              branchId: BRANCH,
              customerId: null,
              customer: null,
              status: 'VOIDED',
              subtotal: new Prisma.Decimal('29.00'),
              discountTotal: new Prisma.Decimal('0.00'),
              total: new Prisma.Decimal('29.00'),
              createdAt: new Date('2026-12-21T12:00:00Z'),
              lines: [
                {
                  productId: PRODUCT,
                  quantity: new Prisma.Decimal('1.000'),
                  unitPrice: new Prisma.Decimal('29.0000'),
                  discount: new Prisma.Decimal('0.00'),
                  lineTotal: new Prisma.Decimal('29.00'),
                  product: { name: 'Panadol' },
                },
              ],
            }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn(),
          findMany: jest.fn(),
        },
      });
      const { service, audit } = serviceWith(tx);
      const calls = tx as unknown as {
        sale: { updateMany: jest.Mock };
        stockItem: { upsert: jest.Mock };
      };

      await service.void(TENANT, USER, BRANCH, 'sale-1');

      expect(calls.sale.updateMany).toHaveBeenCalledWith({
        where: { id: 'sale-1', tenantId: TENANT, branchId: BRANCH, status: 'COMPLETED' },
        data: { status: 'VOIDED' },
      });
      expect(calls.stockItem.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { branchId_productId: { branchId: BRANCH, productId: PRODUCT } },
          update: { quantity: { increment: new Prisma.Decimal('1.000') } },
        }),
      );
      expect(tx.stockMovement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            quantityDelta: new Prisma.Decimal('1.000'),
            reason: 'RETURN',
            referenceType: 'sale_void',
            referenceId: 'sale-1',
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'sale.voided',
          entityId: 'sale-1',
          metadata: { total: '29.00', lineCount: 1 },
        }),
        tx,
      );
    });

    it('refuses a sale that is already voided', async () => {
      const tx = voidTx({
        sale: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'sale-1',
            status: 'VOIDED',
            total: new Prisma.Decimal('29.00'),
            lines: [],
          }),
          updateMany: jest.fn(),
          create: jest.fn(),
          findMany: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);
      const calls = tx as unknown as { stockItem: { upsert: jest.Mock } };

      await expect(service.void(TENANT, USER, BRANCH, 'sale-1')).rejects.toThrow(
        'This sale is already voided',
      );
      expect(calls.stockItem.upsert).not.toHaveBeenCalled();
    });

    it('refuses when another request voided it first', async () => {
      const tx = voidTx({
        sale: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'sale-1',
            status: 'COMPLETED',
            total: new Prisma.Decimal('29.00'),
            lines: [{ productId: PRODUCT, quantity: new Prisma.Decimal('1.000') }],
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          create: jest.fn(),
          findMany: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);
      const calls = tx as unknown as { stockItem: { upsert: jest.Mock } };

      await expect(service.void(TENANT, USER, BRANCH, 'sale-1')).rejects.toThrow(ConflictException);
      expect(calls.stockItem.upsert).not.toHaveBeenCalled();
    });

    it('refuses a sale that is not in this branch', async () => {
      const tx = voidTx({
        sale: {
          findFirst: jest.fn().mockResolvedValue(null),
          updateMany: jest.fn(),
          create: jest.fn(),
          findMany: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      await expect(service.void(TENANT, USER, BRANCH, 'sale-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('voided sales reading', () => {
    function voidedTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        sale: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'sale-1',
              total: new Prisma.Decimal('82.05'),
              createdAt: new Date('2026-12-25T10:00:00Z'),
              _count: { lines: 1 },
            },
            {
              id: 'sale-2',
              total: new Prisma.Decimal('20.00'),
              createdAt: new Date('2026-12-24T10:00:00Z'),
              _count: { lines: 2 },
            },
          ]),
          findFirst: jest.fn(),
          create: jest.fn(),
          updateMany: jest.fn(),
        },
        auditLog: {
          findMany: jest.fn().mockResolvedValue([
            {
              entityId: 'sale-1',
              createdAt: new Date('2026-12-25T11:00:00Z'),
              actorUserId: USER,
              actor: { fullName: 'Mona Hassan' },
            },
          ]),
        },
        ...overrides,
      });
    }

    it('names who voided each sale and when, from the audit record', async () => {
      const { service } = serviceWith(voidedTx());

      const rows = await service.voided(TENANT, BRANCH, {});

      expect(rows).toEqual([
        {
          id: 'sale-1',
          total: '82.05',
          createdAt: new Date('2026-12-25T10:00:00Z'),
          lineCount: 1,
          voidedAt: new Date('2026-12-25T11:00:00Z'),
          voidedById: USER,
          voidedByName: 'Mona Hassan',
        },
        {
          id: 'sale-2',
          total: '20.00',
          createdAt: new Date('2026-12-24T10:00:00Z'),
          lineCount: 2,
          voidedAt: null,
          voidedById: null,
          voidedByName: null,
        },
      ]);
    });

    it('asks only for voided sales, newest first', async () => {
      const tx = voidedTx();
      const { service } = serviceWith(tx);

      await service.voided(TENANT, BRANCH, { from: '2026-12-01', to: '2026-12-31' });

      const calls = tx as unknown as { sale: { findMany: jest.Mock } };
      const query = calls.sale.findMany.mock.calls[0][0];
      expect(query.where).toMatchObject({ tenantId: TENANT, branchId: BRANCH, status: 'VOIDED' });
      expect(query.orderBy).toEqual({ createdAt: 'desc' });
      expect(query.where.createdAt.gte.toISOString()).toBe('2026-11-30T22:00:00.000Z');
    });

    it('returns nothing, and asks for no audit entries, when nothing was voided', async () => {
      const tx = voidedTx({
        sale: {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn(),
          create: jest.fn(),
          updateMany: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      expect(await service.voided(TENANT, BRANCH, {})).toEqual([]);
      const calls = tx as unknown as { auditLog: { findMany: jest.Mock } };
      expect(calls.auditLog.findMany).not.toHaveBeenCalled();
    });
  });

  describe('customer history', () => {
    function historyTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        customer: { findFirst: jest.fn().mockResolvedValue({ id: 'customer-1', name: 'Mona' }) },
        sale: {
          aggregate: jest.fn().mockResolvedValue({
            _count: { _all: 2 },
            _sum: { total: new Prisma.Decimal('109.40') },
            _max: { createdAt: new Date('2026-12-24T10:00:00Z') },
          }),
          findFirst: jest.fn(),
          findMany: jest.fn(),
          create: jest.fn(),
          updateMany: jest.fn(),
        },
        saleLine: {
          createMany: jest.fn(),
          groupBy: jest.fn().mockResolvedValue([
            {
              productId: PRODUCT,
              _sum: {
                quantity: new Prisma.Decimal('3.000'),
                lineTotal: new Prisma.Decimal('82.05'),
              },
            },
            {
              productId: OTHER,
              _sum: {
                quantity: new Prisma.Decimal('1.000'),
                lineTotal: new Prisma.Decimal('27.35'),
              },
            },
          ]),
        },
        ...overrides,
      });
    }

    it('adds up what the customer bought, most money first', async () => {
      const { service } = serviceWith(historyTx());

      const history = await service.customerHistory(TENANT, 'customer-1', {});

      expect(history).toMatchObject({
        customerId: 'customer-1',
        customerName: 'Mona',
        saleCount: 2,
        total: '109.40',
        lastPurchaseAt: new Date('2026-12-24T10:00:00Z'),
        from: null,
        until: null,
      });
      expect(history.products).toEqual([
        { productId: PRODUCT, productName: 'Panadol', quantity: '3.000', amount: '82.05' },
        { productId: OTHER, productName: 'Brufen', quantity: '1.000', amount: '27.35' },
      ]);
    });

    it('counts only completed sales', async () => {
      const tx = historyTx();
      const { service } = serviceWith(tx);

      await service.customerHistory(TENANT, 'customer-1', {});

      const calls = tx as unknown as { sale: { aggregate: jest.Mock } };
      expect(calls.sale.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: TENANT,
            customerId: 'customer-1',
            status: 'COMPLETED',
          }),
        }),
      );
    });

    it('reads a window as Cairo days', async () => {
      const tx = historyTx();
      const { service } = serviceWith(tx);

      await service.customerHistory(TENANT, 'customer-1', { from: '2026-12-01', to: '2026-12-31' });

      const calls = tx as unknown as { sale: { aggregate: jest.Mock } };
      const where = calls.sale.aggregate.mock.calls[0][0].where;
      expect(where.createdAt.gte.toISOString()).toBe('2026-11-30T22:00:00.000Z');
      expect(where.createdAt.lt.toISOString()).toBe('2026-12-31T22:00:00.000Z');
    });

    it('refuses a customer that is not in this pharmacy', async () => {
      const { service } = serviceWith(
        historyTx({ customer: { findFirst: jest.fn().mockResolvedValue(null) } }),
      );

      await expect(service.customerHistory(TENANT, 'customer-1', {})).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
