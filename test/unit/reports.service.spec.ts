import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { ReportsService } from '../../src/reports/reports.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const BRANCH_A = 'branch-a';
const BRANCH_B = 'branch-b';

function serviceWith(tx: Record<string, unknown>): ReportsService {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
  return new ReportsService(tenantPrisma, audit);
}

function serviceAndAudit(tx: Record<string, unknown>) {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const record = jest.fn().mockResolvedValue(undefined);
  const service = new ReportsService(tenantPrisma, { record } as unknown as AuditService);
  return { service, record };
}

function baseTx(overrides: Record<string, unknown> = {}) {
  return {
    sale: {
      groupBy: jest.fn().mockResolvedValue([
        {
          branchId: BRANCH_A,
          _count: { _all: 3 },
          _sum: {
            subtotal: new Prisma.Decimal('120.50'),
            discountTotal: new Prisma.Decimal('5.25'),
            total: new Prisma.Decimal('115.25'),
          },
        },
        {
          branchId: BRANCH_B,
          _count: { _all: 1 },
          _sum: {
            subtotal: new Prisma.Decimal('10.00'),
            discountTotal: null,
            total: new Prisma.Decimal('10.00'),
          },
        },
      ]),
    },
    branch: {
      findMany: jest.fn().mockResolvedValue([
        { id: BRANCH_A, name: 'Main' },
        { id: BRANCH_B, name: 'Second' },
      ]),
    },
    ...overrides,
  };
}

describe('ReportsService', () => {
  it('reports each branch with its money, largest net first', async () => {
    const service = serviceWith(baseTx());

    const rows = await service.branchPerformance(TENANT, { from: '2026-12-22', to: '2026-12-22' });

    expect(rows.map((row) => row.branchName)).toEqual(['Main', 'Second']);
    expect(rows[0]).toMatchObject({
      branchId: BRANCH_A,
      count: 3,
      gross: '120.50',
      discounts: '5.25',
      net: '115.25',
    });
    expect(rows[1]).toMatchObject({ count: 1, gross: '10.00', discounts: '0.00', net: '10.00' });
    expect(rows[0].from.toISOString()).toBe('2026-12-21T22:00:00.000Z');
    expect(rows[0].until.toISOString()).toBe('2026-12-22T22:00:00.000Z');
  });

  it('counts only completed sales', async () => {
    const tx = baseTx();
    const service = serviceWith(tx);

    await service.branchPerformance(TENANT, {});

    expect(tx.sale.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT, status: 'COMPLETED' }),
      }),
    );
  });

  it('defaults to the last thirty Cairo days', async () => {
    const tx = baseTx();
    const service = serviceWith(tx);

    const rows = await service.branchPerformance(TENANT, {});
    const where = (tx.sale.groupBy as jest.Mock).mock.calls[0][0].where;

    const days = (where.createdAt.lt.getTime() - where.createdAt.gte.getTime()) / 86400000;
    expect(days).toBe(30);
    expect(where.createdAt.gte.getUTCHours()).toBe(22);
    expect(rows[0].from.getTime()).toBe(where.createdAt.gte.getTime());
  });

  it('returns nothing when no branch sold anything', async () => {
    const tx = baseTx({
      sale: { groupBy: jest.fn().mockResolvedValue([]) },
    });
    const service = serviceWith(tx);

    expect(await service.branchPerformance(TENANT, {})).toEqual([]);
    expect(tx.branch.findMany).not.toHaveBeenCalled();
  });

  describe('dailySales', () => {
    function dailyTx(queryRaw: jest.Mock) {
      return baseTx({ $queryRaw: queryRaw });
    }

    it('returns one row per day with the money as strings', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        { day: '2026-12-23', count: 5, gross: '150.00', discounts: '5.00', net: '145.00' },
        { day: '2026-12-22', count: 2, gross: '40.00', discounts: '0.00', net: '40.00' },
      ]);
      const service = serviceWith(dailyTx(queryRaw));

      const rows = await service.dailySales(TENANT, { from: '2026-12-22', to: '2026-12-23' });

      expect(rows).toEqual([
        { day: '2026-12-23', count: 5, gross: '150.00', discounts: '5.00', net: '145.00' },
        { day: '2026-12-22', count: 2, gross: '40.00', discounts: '0.00', net: '40.00' },
      ]);
    });

    it('covers the last thirty Cairo days when no window is given', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(dailyTx(queryRaw));

      await service.dailySales(TENANT, {});

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      const from = values[2] as Date;
      const until = values[3] as Date;
      expect((until.getTime() - from.getTime()) / 86400000).toBe(30);
      expect(from.getUTCHours()).toBe(22);
    });

    it('uses the window the caller gave', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(dailyTx(queryRaw));

      await service.dailySales(TENANT, { from: '2026-12-22', to: '2026-12-22' });

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect((values[2] as Date).toISOString()).toBe('2026-12-21T22:00:00.000Z');
      expect((values[3] as Date).toISOString()).toBe('2026-12-22T22:00:00.000Z');
    });

    it('returns nothing when there were no sales', async () => {
      const service = serviceWith(dailyTx(jest.fn().mockResolvedValue([])));

      expect(await service.dailySales(TENANT, {})).toEqual([]);
    });
  });

  describe('payables', () => {
    it('returns the money as strings and the count as a number', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        {
          supplier_id: 'supplier-1',
          supplier_name: 'Nile',
          invoice_count: 2,
          billed: '500.000000000000',
          paid: '200.00',
          credited: '50.50',
          outstanding: '249.50',
        },
      ]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      const rows = await service.payables(TENANT, {});

      expect(rows).toEqual([
        {
          supplierId: 'supplier-1',
          supplierName: 'Nile',
          invoiceCount: 2,
          billed: '500.00',
          paid: '200.00',
          credited: '50.50',
          outstanding: '249.50',
        },
      ]);
      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect(values[0]).toBe(TENANT);
      expect(values.slice(-2)).toEqual([null, null]);
    });

    it('passes a supplier filter through and refuses one that is not a UUID', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));
      const supplier = '33333333-3333-7333-8333-333333333333';

      await service.payables(TENANT, { supplierId: supplier });

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect(values.slice(-2)).toEqual([supplier, supplier]);
      const refused = service.payables(TENANT, { supplierId: 'not-a-uuid' });
      await expect(refused).rejects.toBeInstanceOf(BadRequestException);
      await refused.catch((error: BadRequestException) => {
        expect(error.getResponse()).toMatchObject({ message: ['supplierId must be a UUID'] });
      });
    });

    it('returns nothing when no supplier has any money recorded', async () => {
      const service = serviceWith(baseTx({ $queryRaw: jest.fn().mockResolvedValue([]) }));

      expect(await service.payables(TENANT, {})).toEqual([]);
    });
  });

  describe('purchases', () => {
    it('returns the money and the quantity as strings, and the counts as numbers', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        {
          supplier_id: 'supplier-1',
          supplier_name: 'Nile',
          product_id: 'product-1',
          product_name: 'Panadol',
          invoice_count: 2,
          quantity: '15.000000000000',
          amount: '300.000000000000',
        },
      ]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      const rows = await service.purchases(TENANT, {});

      expect(rows[0]).toMatchObject({
        supplierId: 'supplier-1',
        supplierName: 'Nile',
        productId: 'product-1',
        productName: 'Panadol',
        invoiceCount: 2,
        quantity: '15.000',
        amount: '300.00',
      });
    });

    it('covers the last thirty Cairo days by default, as whole days', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      await service.purchases(TENANT, {});

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      const fromDay = values[2] as string;
      const untilDay = values[3] as string;
      expect(fromDay).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      expect(untilDay).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      const days =
        (new Date(untilDay + 'T00:00:00Z').getTime() - new Date(fromDay + 'T00:00:00Z').getTime()) /
        86400000;
      expect(days).toBe(29);
    });

    it('uses the window the caller gave, as whole days', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      await service.purchases(TENANT, { from: '2026-12-01', to: '2026-12-31' });

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect(values[2]).toBe('2026-12-01');
      expect(values[3]).toBe('2026-12-31');
    });

    it('returns nothing when nothing was bought', async () => {
      const service = serviceWith(baseTx({ $queryRaw: jest.fn().mockResolvedValue([]) }));

      expect(await service.purchases(TENANT, {})).toEqual([]);
    });
  });

  describe('supplierStatement', () => {
    const SUPPLIER = '33333333-3333-7333-8333-333333333333';

    function statementTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        supplier: { findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Nile' }) },
        purchaseInvoice: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'invoice-1',
              invoiceNumber: 'INV-1',
              invoiceDate: new Date('2026-12-10T00:00:00.000Z'),
              total: new Prisma.Decimal('200.00'),
              createdAt: new Date('2026-12-10T09:00:00Z'),
            },
            {
              id: 'invoice-2',
              invoiceNumber: 'INV-2',
              invoiceDate: new Date('2026-12-20T00:00:00.000Z'),
              total: new Prisma.Decimal('100.00'),
              createdAt: new Date('2026-12-20T09:00:00Z'),
            },
          ]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { total: null } }),
        },
        supplierPayment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'payment-1',
              paidOn: new Date('2026-12-10T00:00:00.000Z'),
              amount: new Prisma.Decimal('50.00'),
              method: 'cash',
              reference: 'RCPT-1',
              note: null,
              createdAt: new Date('2026-12-10T11:00:00Z'),
            },
          ]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
        },
        purchaseCreditNote: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'credit-1',
              creditNumber: 'CN-1',
              issuedOn: new Date('2026-12-15T00:00:00.000Z'),
              amount: new Prisma.Decimal('25.00'),
              reason: 'damaged',
              createdAt: new Date('2026-12-15T09:00:00Z'),
            },
          ]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
        },
        ...overrides,
      });
    }

    it('lists invoices, credits and payments in date order with a running balance', async () => {
      const service = serviceWith(statementTx());

      const statement = await service.supplierStatement(TENANT, SUPPLIER, {});

      expect(statement.openingBalance).toBe('0.00');
      expect(statement.closingBalance).toBe('225.00');
      expect(statement.entries.map((entry) => entry.reference)).toEqual([
        'INV-1',
        'RCPT-1',
        'CN-1',
        'INV-2',
      ]);
      expect(statement.entries.map((entry) => entry.balance)).toEqual([
        '200.00',
        '150.00',
        '125.00',
        '225.00',
      ]);
      expect(statement.entries[0]).toMatchObject({
        kind: 'invoice',
        debit: '200.00',
        credit: null,
      });
      expect(statement.entries[1]).toMatchObject({
        kind: 'payment',
        debit: null,
        credit: '50.00',
        description: 'cash',
      });
      expect(statement.entries[2]).toMatchObject({
        kind: 'credit_note',
        credit: '25.00',
        description: 'damaged',
      });
    });

    it('carries what happened before the window into the opening balance', async () => {
      const tx = statementTx({
        purchaseInvoice: {
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { total: new Prisma.Decimal('500.00') } }),
        },
        supplierPayment: {
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest
            .fn()
            .mockResolvedValue({ _sum: { amount: new Prisma.Decimal('200.00') } }),
        },
        purchaseCreditNote: {
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('50.00') } }),
        },
      });
      const service = serviceWith(tx);

      const statement = await service.supplierStatement(TENANT, SUPPLIER, {
        from: '2026-12-01',
        to: '2026-12-31',
      });

      expect(statement.openingBalance).toBe('250.00');
      expect(statement.closingBalance).toBe('250.00');
      expect(statement.entries).toEqual([]);
      const invoiceQuery = (
        tx as unknown as {
          purchaseInvoice: { findMany: jest.Mock };
        }
      ).purchaseInvoice.findMany;
      expect(invoiceQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            invoiceDate: {
              gte: new Date('2026-12-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T00:00:00.000Z'),
            },
          }),
        }),
      );
    });

    it('refuses a supplier that is not in this pharmacy', async () => {
      const service = serviceWith(
        statementTx({ supplier: { findFirst: jest.fn().mockResolvedValue(null) } }),
      );

      await expect(service.supplierStatement(TENANT, SUPPLIER, {})).rejects.toThrow(
        'Supplier not found',
      );
    });
  });

  describe('soldProducts', () => {
    it('returns the money and the quantity as strings, and the counts as numbers', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        {
          product_id: 'product-1',
          product_name: 'Panadol',
          sale_count: 3,
          quantity: '7.000000000000',
          amount: '191.450000000000',
        },
      ]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      const rows = await service.soldProducts(TENANT, {});

      expect(rows[0]).toMatchObject({
        productId: 'product-1',
        productName: 'Panadol',
        saleCount: 3,
        quantity: '7.000',
        amount: '191.45',
      });
    });

    it('covers the last thirty Cairo days by default', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      await service.soldProducts(TENANT, {});

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      const from = values[2] as Date;
      const until = values[3] as Date;
      expect((until.getTime() - from.getTime()) / 86400000).toBe(30);
      expect(from.getUTCHours()).toBe(22);
    });

    it('uses the window the caller gave', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      await service.soldProducts(TENANT, { from: '2026-12-01', to: '2026-12-31' });

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      expect((values[2] as Date).toISOString()).toBe('2026-11-30T22:00:00.000Z');
      expect((values[3] as Date).toISOString()).toBe('2026-12-31T22:00:00.000Z');
    });
  });

  describe('cashiers', () => {
    it('returns one row per user with the money as strings', async () => {
      const queryRaw = jest.fn().mockResolvedValue([
        {
          user_id: 'user-1',
          user_name: 'Mona Hassan',
          sale_count: 4,
          gross: '400.00',
          discounts: '10.00',
          net: '390.00',
        },
        {
          user_id: null,
          user_name: null,
          sale_count: 1,
          gross: '20.00',
          discounts: '0.00',
          net: '20.00',
        },
      ]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      const rows = await service.cashiers(TENANT, {});

      expect(rows[0]).toMatchObject({
        userId: 'user-1',
        userName: 'Mona Hassan',
        saleCount: 4,
        gross: '400.00',
        discounts: '10.00',
        net: '390.00',
      });
      // A sale with no recorded user is kept rather than dropped, so the rows add up to the day.
      expect(rows[1]).toMatchObject({ userId: null, userName: null, net: '20.00' });
    });

    it('covers the last thirty Cairo days by default', async () => {
      const queryRaw = jest.fn().mockResolvedValue([]);
      const service = serviceWith(baseTx({ $queryRaw: queryRaw }));

      await service.cashiers(TENANT, {});

      const values = queryRaw.mock.calls[0].slice(1) as unknown[];
      const from = values[1] as Date;
      const until = values[2] as Date;
      expect((until.getTime() - from.getTime()) / 86400000).toBe(30);
    });
  });

  describe('dayClose', () => {
    const BRANCH = '22222222-2222-7222-8222-222222222222';

    function closeTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH, name: 'Main' }) },
        sale: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'sale-untendered',
              createdAt: new Date('2026-12-25T09:00:00Z'),
              total: new Prisma.Decimal('54.70'),
              createdBy: 'user-1',
            },
          ]),
          count: jest.fn().mockResolvedValue(1),
          aggregate: jest.fn().mockResolvedValue({
            _count: { _all: 3 },
            _sum: {
              subtotal: new Prisma.Decimal('300.00'),
              discountTotal: new Prisma.Decimal('10.00'),
              total: new Prisma.Decimal('290.00'),
            },
            _min: { createdAt: new Date('2026-12-25T07:00:00Z') },
            _max: { createdAt: new Date('2026-12-25T18:00:00Z') },
          }),
          groupBy: jest.fn(),
        },
        auditLog: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { metadata: { total: '82.05', lineCount: 1 } },
              { metadata: { total: '17.95', lineCount: 1 } },
            ]),
        },
        stockMovement: {
          create: jest.fn(),
          count: jest.fn().mockResolvedValue(9),
        },
        salePayment: {
          findMany: jest.fn().mockResolvedValue([
            { method: 'CASH', amount: new Prisma.Decimal('200.00') },
            { method: 'CARD', amount: new Prisma.Decimal('90.00') },
          ]),
        },
        saleReturn: {
          findMany: jest.fn().mockResolvedValue([
            { refundMethod: 'CASH', refundAmount: new Prisma.Decimal('20.00') },
            { refundMethod: 'STORE_CREDIT', refundAmount: new Prisma.Decimal('12.00') },
          ]),
        },
        expense: {
          findMany: jest.fn().mockResolvedValue([
            { method: 'CASH', amount: new Prisma.Decimal('30.00') },
            { method: 'CARD', amount: new Prisma.Decimal('70.00') },
          ]),
        },
        cashCount: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({
              id: 'count-1',
              day: data.day,
              periodStart: data.periodStart,
              periodEnd: data.periodEnd,
              countedAmount: data.countedAmount,
              expectedAmount: data.expectedAmount,
              difference: data.difference,
              note: data.note,
              countedBy: data.countedBy,
              createdAt: new Date('2026-12-25T20:00:00Z'),
            }),
          ),
        },
        ...overrides,
      });
    }

    it('gathers the day: takings, voids and shelf movements', async () => {
      const service = serviceWith(closeTx());

      const close = await service.dayClose(TENANT, BRANCH, { date: '2026-12-25' });

      expect(close).toMatchObject({
        branchId: BRANCH,
        branchName: 'Main',
        day: '2026-12-25',
        saleCount: 3,
        gross: '300.00',
        discounts: '10.00',
        net: '290.00',
        voidCount: 2,
        voidValue: '100.00',
        stockMovementCount: 9,
        taken: { cash: '200.00', card: '90.00', total: '290.00' },
        refunded: { cash: '20.00', card: '0.00', storeCredit: '12.00', total: '32.00' },
        expenses: { cash: '30.00', card: '70.00', total: '100.00' },
        cashExpected: '150.00',
        untendered: '0.00',
        untenderedCount: 1,
        cashReconciled: true,
      });
      expect(close.untenderedSales).toEqual([
        {
          id: 'sale-untendered',
          createdAt: new Date('2026-12-25T09:00:00Z'),
          total: '54.70',
          createdBy: 'user-1',
        },
      ]);
      expect(close.firstSaleAt).toEqual(new Date('2026-12-25T07:00:00Z'));
    });

    it('reports sales with no tender as untendered rather than as cash', async () => {
      const service = serviceWith(
        closeTx({
          salePayment: { findMany: jest.fn().mockResolvedValue([]) },
          saleReturn: { findMany: jest.fn().mockResolvedValue([]) },
          expense: { findMany: jest.fn().mockResolvedValue([]) },
        }),
      );

      const close = await service.dayClose(TENANT, BRANCH, { date: '2026-12-25' });

      expect(close.taken).toEqual({ cash: '0.00', card: '0.00', total: '0.00' });
      expect(close.refunded).toEqual({
        cash: '0.00',
        card: '0.00',
        storeCredit: '0.00',
        total: '0.00',
      });
      expect(close.cashExpected).toBe('0.00');
      expect(close.untendered).toBe('290.00');
    });

    it('records a count against what the day says the drawer should hold', async () => {
      const tx = closeTx({ expense: { findMany: jest.fn().mockResolvedValue([]) } });
      const service = serviceWith(tx);

      const count = await service.recordCashCount(TENANT, 'user-1', BRANCH, {
        date: '2026-12-25',
        countedAmount: '170.00',
        note: 'ten short at the end of the shift',
      });

      expect(count).toMatchObject({
        day: '2026-12-25',
        countedAmount: '170.00',
        expectedAmount: '180.00',
        difference: '-10.00',
        note: 'ten short at the end of the shift',
        wholeDay: true,
      });
    });

    it('counts a shift inside the day when a window is given', async () => {
      const tx = closeTx({ expense: { findMany: jest.fn().mockResolvedValue([]) } });
      const service = serviceWith(tx);

      const count = await service.recordCashCount(TENANT, 'user-1', BRANCH, {
        date: '2026-12-25',
        from: '09:00',
        until: '17:00',
        countedAmount: '100.00',
      });

      expect(count.wholeDay).toBe(false);
      // the Cairo day starts at 22:00 UTC the evening before, so 09:00 is eleven hours into it
      expect(count.periodStart.toISOString()).toBe('2026-12-25T07:00:00.000Z');
      expect(count.periodEnd.toISOString()).toBe('2026-12-25T15:00:00.000Z');
    });

    it('writes the count to the audit log with what was counted and what was expected', async () => {
      const { service, record } = serviceAndAudit(
        closeTx({ expense: { findMany: jest.fn().mockResolvedValue([]) } }),
      );

      const count = await service.recordCashCount(TENANT, 'user-1', BRANCH, {
        date: '2026-12-25',
        countedAmount: '170.00',
      });

      expect(record).toHaveBeenCalledTimes(1);
      expect(record.mock.calls[0][0]).toMatchObject({
        tenantId: TENANT,
        branchId: BRANCH,
        actorUserId: 'user-1',
        action: 'cash_count.recorded',
        entityType: 'cash_count',
        entityId: count.id,
        metadata: {
          day: '2026-12-25',
          counted: '170.00',
          expected: '180.00',
          difference: '-10.00',
        },
      });
    });

    it('reports the latest count with the day', async () => {
      const tx = closeTx({
        cashCount: {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue({
            id: 'count-1',
            day: new Date('2026-12-25T00:00:00.000Z'),
            periodStart: new Date('2026-12-24T22:00:00.000Z'),
            periodEnd: new Date('2026-12-25T22:00:00.000Z'),
            countedAmount: new Prisma.Decimal('170.00'),
            expectedAmount: new Prisma.Decimal('180.00'),
            difference: new Prisma.Decimal('-10.00'),
            note: null,
            countedBy: 'user-1',
            createdAt: new Date('2026-12-25T20:00:00Z'),
          }),
          create: jest.fn(),
        },
      });
      const service = serviceWith(tx);

      const close = await service.dayClose(TENANT, BRANCH, { date: '2026-12-25' });

      expect(close.cashCount).toMatchObject({
        countedAmount: '170.00',
        expectedAmount: '180.00',
        difference: '-10.00',
      });
    });

    it('reads the day as a Cairo day, midnight to midnight', async () => {
      const tx = closeTx();
      const service = serviceWith(tx);

      await service.dayClose(TENANT, BRANCH, { date: '2026-12-25' });

      const calls = tx as unknown as { sale: { aggregate: jest.Mock } };
      const where = calls.sale.aggregate.mock.calls[0][0].where;
      expect(where.createdAt.gte.toISOString()).toBe('2026-12-24T22:00:00.000Z');
      expect(where.createdAt.lt.toISOString()).toBe('2026-12-25T22:00:00.000Z');
    });

    it('defaults to today, and refuses a date that is not a day', async () => {
      const tx = closeTx();
      const service = serviceWith(tx);

      const close = await service.dayClose(TENANT, BRANCH, {});
      expect(close.day).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);

      const bad = service.dayClose(TENANT, BRANCH, { date: '25-12-2026' });
      await expect(bad).rejects.toBeInstanceOf(BadRequestException);
      await bad.catch((error: BadRequestException) => {
        expect(error.getResponse()).toMatchObject({
          message: ['date must be a calendar date like 2026-12-25'],
        });
      });
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const service = serviceWith(
        closeTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } }),
      );

      await expect(service.dayClose(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('profit', () => {
    const BRANCH = '22222222-2222-7222-8222-222222222222';

    function profitTx(overrides: Record<string, unknown> = {}) {
      return baseTx({
        branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH, name: 'Main' }) },
        saleLine: {
          findMany: jest.fn().mockResolvedValue([
            {
              productId: 'p-costed',
              quantity: new Prisma.Decimal('2.000'),
              lineTotal: new Prisma.Decimal('20.00'),
            },
            {
              productId: 'p-never-bought',
              quantity: new Prisma.Decimal('1.000'),
              lineTotal: new Prisma.Decimal('12.00'),
            },
          ]),
        },
        sale: {
          aggregate: jest.fn().mockResolvedValue({
            _count: { _all: 2 },
            _sum: {
              subtotal: new Prisma.Decimal('32.00'),
              discountTotal: new Prisma.Decimal('0.00'),
              total: new Prisma.Decimal('32.00'),
            },
          }),
          groupBy: jest.fn(),
          findMany: jest.fn(),
          count: jest.fn(),
        },
        purchaseInvoiceLine: {
          groupBy: jest.fn().mockResolvedValue([
            {
              productId: 'p-costed',
              _sum: {
                quantity: new Prisma.Decimal('10.000'),
                lineTotal: new Prisma.Decimal('50.00'),
              },
            },
          ]),
        },
        expense: {
          findMany: jest
            .fn()
            .mockResolvedValue([{ method: 'CASH', amount: new Prisma.Decimal('5.00') }]),
        },
        saleReturn: { findMany: jest.fn().mockResolvedValue([]) },
        ...overrides,
      });
    }

    it('takes the cost of the goods and the expenses off the takings', async () => {
      const service = serviceWith(profitTx());

      const profit = await service.profit(TENANT, BRANCH, {});

      expect(profit).toMatchObject({
        saleCount: 2,
        gross: '32.00',
        net: '32.00',
        // two boxes at the average cost of 5.00 each
        costOfGoods: '10.00',
        // the product never bought cannot be costed, so its revenue is reported apart
        uncostedSales: '12.00',
        expenses: { cash: '5.00', card: '0.00', total: '5.00' },
        // 32.00 net, less 12.00 uncosted, less 10.00 cost, less 5.00 expenses
        profit: '5.00',
      });
      expect(profit.note).toContain('Estimated');
    });

    it('takes a return off both sides: the refund off the takings and the goods off the cost', async () => {
      const service = serviceWith(
        profitTx({
          saleReturn: {
            findMany: jest.fn().mockResolvedValue([
              {
                refundAmount: new Prisma.Decimal('10.00'),
                lines: [
                  {
                    productId: 'p-costed',
                    quantity: new Prisma.Decimal('1.000'),
                    lineTotal: new Prisma.Decimal('10.00'),
                  },
                ],
              },
            ]),
          },
        }),
      );

      const profit = await service.profit(TENANT, BRANCH, {});

      expect(profit.returns).toEqual({ refunded: '10.00', costOfGoods: '5.00' });
      // 32.00 net less the 10.00 refund is 22.00; less 12.00 uncosted is 10.00; less the 5.00 cost that is left after
      // the returned box came back; less 5.00 expenses
      expect(profit.profit).toBe('0.00');
      expect(profit.costOfGoods).toBe('5.00');
    });

    it('says so when nothing has been bought and nothing can be costed', async () => {
      const service = serviceWith(
        profitTx({ purchaseInvoiceLine: { groupBy: jest.fn().mockResolvedValue([]) } }),
      );

      const profit = await service.profit(TENANT, BRANCH, {});

      expect(profit.costOfGoods).toBe('0.00');
      expect(profit.uncostedSales).toBe('32.00');
      expect(profit.profit).toBe('-5.00');
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const service = serviceWith(
        profitTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } }),
      );

      await expect(service.profit(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });
});
