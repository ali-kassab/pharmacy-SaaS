import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StockService } from '../../src/stock/stock.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const BRANCH = 'branch-1';
const PRODUCT = '11111111-1111-7111-8111-111111111111';

function serviceWith(tx: Record<string, unknown>): StockService {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  return new StockService(tenantPrisma);
}

function baseTx(overrides: Record<string, unknown> = {}) {
  return {
    branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH }) },
    product: {
      findFirst: jest.fn().mockResolvedValue({ id: PRODUCT, name: 'Panadol', unit: 'box' }),
    },
    stockItem: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => ({
        id: 'item-1',
        quantity: new Prisma.Decimal(data.quantity),
        updatedAt: new Date('2026-12-21T00:00:00Z'),
      })),
      update: jest.fn(),
    },
    stockBatch: { upsert: jest.fn().mockResolvedValue({ id: 'batch-1' }) },
    stockMovement: { create: jest.fn().mockResolvedValue({ id: 'movement-1' }) },
    ...overrides,
  };
}

describe('StockService', () => {
  it('records a receipt and its movement together', async () => {
    const tx = baseTx();
    const service = serviceWith(tx);

    const result = await service.receive(TENANT, BRANCH, {
      productId: PRODUCT,
      quantity: '12.500',
    });

    expect(result.quantity).toBe('12.500');
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        branchId: BRANCH,
        productId: PRODUCT,
        quantityDelta: expect.any(Prisma.Decimal),
        reason: 'RECEIPT',
        batchId: null,
      }),
    });
  });

  it('adds to an existing quantity rather than replacing it', async () => {
    const existing = {
      id: 'item-1',
      quantity: new Prisma.Decimal('10'),
    };
    const tx = baseTx({
      stockItem: {
        findUnique: jest.fn().mockResolvedValue(existing),
        create: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) => ({
          id: 'item-1',
          quantity: data.quantity,
          updatedAt: new Date('2026-12-21T00:00:00Z'),
        })),
      },
    });
    const service = serviceWith(tx);

    const result = await service.receive(TENANT, BRANCH, { productId: PRODUCT, quantity: '2.5' });

    expect(result.quantity).toBe('12.500');
  });

  it('attaches a movement to the batch when one is given', async () => {
    const tx = baseTx();
    const service = serviceWith(tx);

    await service.receive(TENANT, BRANCH, {
      productId: PRODUCT,
      quantity: '5',
      batchNumber: 'B-1',
      expiryDate: '2027-06-30',
    });

    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ batchId: 'batch-1' }),
    });
  });

  it('refuses an adjustment that would take stock below zero', async () => {
    const tx = baseTx({
      stockItem: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'item-1', quantity: new Prisma.Decimal('3') }),
        create: jest.fn(),
        update: jest.fn(),
      },
    });
    const service = serviceWith(tx);

    await expect(
      service.adjust(TENANT, BRANCH, {
        productId: PRODUCT,
        quantityDelta: '-4',
        reason: 'DAMAGE',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('applies an adjustment that stays at or above zero', async () => {
    const tx = baseTx({
      stockItem: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'item-1', quantity: new Prisma.Decimal('3') }),
        create: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) => ({
          id: 'item-1',
          quantity: data.quantity,
          updatedAt: new Date('2026-12-21T00:00:00Z'),
        })),
      },
    });
    const service = serviceWith(tx);

    const result = await service.adjust(TENANT, BRANCH, {
      productId: PRODUCT,
      quantityDelta: '-3',
      reason: 'DAMAGE',
    });

    expect(result.quantity).toBe('0.000');
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reason: 'DAMAGE' }),
    });
  });

  it('refuses an adjustment for a product with no stock at the branch', async () => {
    const service = serviceWith(baseTx());

    await expect(
      service.adjust(TENANT, BRANCH, {
        productId: PRODUCT,
        quantityDelta: '-1',
        reason: 'DAMAGE',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses a branch that is not the tenant's", async () => {
    const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
    const service = serviceWith(tx);

    await expect(
      service.receive(TENANT, 'other-branch', { productId: PRODUCT, quantity: '1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('StockService.transfer', () => {
  const TO_BRANCH = '22222222-2222-7222-8222-222222222222';

  it('refuses a transfer to the same branch', async () => {
    const sameBranch = '33333333-3333-7333-8333-333333333333';
    const service = serviceWith(baseTx());

    await expect(
      service.transfer(TENANT, sameBranch, {
        productId: PRODUCT,
        toBranchId: sameBranch,
        quantity: '1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a transfer larger than the stock on hand', async () => {
    const tx = baseTx({
      stockItem: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'item-1', quantity: new Prisma.Decimal('2') }),
        create: jest.fn(),
        update: jest.fn(),
      },
    });
    const service = serviceWith(tx);

    await expect(
      service.transfer(TENANT, BRANCH, {
        productId: PRODUCT,
        toBranchId: TO_BRANCH,
        quantity: '3',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.stockMovement.create).not.toHaveBeenCalled();
  });

  it('writes both movements when the transfer succeeds', async () => {
    const tx = baseTx({
      stockItem: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ id: 'item-1', quantity: new Prisma.Decimal('10') })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: 'item-2' }),
        update: jest.fn().mockImplementation(({ data }) => ({
          id: 'item-1',
          quantity: data.quantity,
          updatedAt: new Date('2026-12-21T00:00:00Z'),
        })),
      },
    });
    const service = serviceWith(tx);

    const result = await service.transfer(TENANT, BRANCH, {
      productId: PRODUCT,
      toBranchId: TO_BRANCH,
      quantity: '4',
    });

    expect(result.quantity).toBe('6.000');
    expect(tx.stockMovement.create).toHaveBeenCalledTimes(2);
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reason: 'TRANSFER_OUT', branchId: BRANCH }),
    });
    expect(tx.stockMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ reason: 'TRANSFER_IN', branchId: TO_BRANCH }),
    });
  });

  describe('movements', () => {
    function movementsTx(findMany: jest.Mock) {
      return baseTx({
        stockMovement: { create: jest.fn(), findMany },
      });
    }

    it('returns the branch log newest first with the product name', async () => {
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'movement-2',
          productId: PRODUCT,
          batchId: null,
          quantityDelta: new Prisma.Decimal('-2'),
          reason: 'SALE',
          referenceType: 'sale',
          referenceId: 'sale-1',
          createdAt: new Date('2026-12-22T10:00:00Z'),
          product: { name: 'Panadol' },
        },
      ]);
      const service = serviceWith(movementsTx(findMany));

      const rows = await service.movements(TENANT, BRANCH, {});

      expect(rows).toEqual([
        {
          id: 'movement-2',
          productId: PRODUCT,
          productName: 'Panadol',
          batchId: null,
          quantityDelta: '-2.000',
          reason: 'SALE',
          referenceType: 'sale',
          referenceId: 'sale-1',
          createdAt: new Date('2026-12-22T10:00:00Z'),
        },
      ]);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: TENANT, branchId: BRANCH },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      );
    });

    it('filters by product when asked', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = serviceWith(movementsTx(findMany));

      await service.movements(TENANT, BRANCH, { productId: PRODUCT });

      expect(findMany.mock.calls[0][0].where).toEqual({
        tenantId: TENANT,
        branchId: BRANCH,
        productId: PRODUCT,
      });
    });

    it('applies the window', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = serviceWith(movementsTx(findMany));

      await service.movements(TENANT, BRANCH, { from: '2026-12-22', to: '2026-12-22' });

      const where = findMany.mock.calls[0][0].where;
      expect(where.createdAt.gte.toISOString()).toBe('2026-12-21T22:00:00.000Z');
      expect(where.createdAt.lt.toISOString()).toBe('2026-12-22T22:00:00.000Z');
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const service = serviceWith(tx);

      await expect(service.movements(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('batches', () => {
    function batchesTx(findMany: jest.Mock) {
      return baseTx({ stockBatch: { upsert: jest.fn(), findMany } });
    }

    it('returns batches soonest expiry first with the expiry as a calendar day', async () => {
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'batch-1',
          productId: PRODUCT,
          batchNumber: 'B-1',
          expiryDate: new Date('2020-01-31T00:00:00Z'),
          quantity: new Prisma.Decimal('4'),
          product: { name: 'Panadol' },
        },
        {
          id: 'batch-2',
          productId: PRODUCT,
          batchNumber: 'B-2',
          expiryDate: null,
          quantity: new Prisma.Decimal('2.5'),
          product: { name: 'Panadol' },
        },
      ]);
      const service = serviceWith(batchesTx(findMany));

      const rows = await service.batches(TENANT, BRANCH, {});

      expect(rows).toEqual([
        {
          id: 'batch-1',
          productId: PRODUCT,
          productName: 'Panadol',
          batchNumber: 'B-1',
          expiryDate: '2020-01-31',
          quantity: '4.000',
          expired: true,
        },
        {
          id: 'batch-2',
          productId: PRODUCT,
          productName: 'Panadol',
          batchNumber: 'B-2',
          expiryDate: null,
          quantity: '2.500',
          expired: false,
        },
      ]);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
          take: 100,
        }),
      );
    });

    it('filters by expiry cut-off', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = serviceWith(batchesTx(findMany));

      await service.batches(TENANT, BRANCH, { expiring: '2026-12-31' });

      expect(findMany.mock.calls[0][0].where.expiryDate).toEqual({
        lte: new Date('2026-12-31T00:00:00Z'),
      });
    });

    it('refuses a branch that is not in this pharmacy', async () => {
      const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
      const service = serviceWith(tx);

      await expect(service.batches(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    });
  });
});
