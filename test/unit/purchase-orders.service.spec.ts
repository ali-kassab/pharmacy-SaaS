import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { PurchaseOrdersService } from '../../src/purchase-orders/purchase-orders.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const BRANCH = '66666666-6666-7666-8666-666666666666';
const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const PRODUCT = '44444444-4444-7444-8444-444444444444';
const ORDER = '77777777-7777-7777-8777-777777777777';
const OTHER_PRODUCT = '55555555-5555-7555-8555-555555555555';

function serviceWith(tx: Tx): {
  service: PurchaseOrdersService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return {
    service: new PurchaseOrdersService(tenantPrisma, audit as unknown as AuditService),
    audit,
  };
}

interface Tx {
  branch: { findFirst: jest.Mock };
  supplier: { findFirst: jest.Mock };
  product: { findMany: jest.Mock };
  purchaseOrder: {
    create: jest.Mock;
    findMany: jest.Mock;
    findFirst: jest.Mock;
    updateMany: jest.Mock;
  };
  purchaseOrderLine: { createMany: jest.Mock; deleteMany: jest.Mock };
}

function baseTx(overrides: Partial<Tx> = {}): Tx {
  return {
    branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH }) },
    supplier: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: SUPPLIER, name: 'Nile Medical', isActive: true }),
    },
    product: { findMany: jest.fn().mockResolvedValue([{ id: PRODUCT, name: 'Panadol' }]) },
    purchaseOrder: {
      create: jest.fn().mockResolvedValue({
        id: ORDER,
        status: 'DRAFT',
        createdAt: new Date('2026-12-23T15:00:00Z'),
      }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    purchaseOrderLine: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER,
    branchId: BRANCH,
    supplierId: SUPPLIER,
    status: 'DRAFT',
    orderedAt: null,
    expectedAt: null,
    note: null,
    createdAt: new Date('2026-12-23T15:00:00Z'),
    supplier: { name: 'Nile Medical' },
    lines: [
      {
        productId: PRODUCT,
        quantity: new Prisma.Decimal('12.500'),
        unitCost: new Prisma.Decimal('18.2750'),
        lineTotal: new Prisma.Decimal('228.44'),
        product: { name: 'Panadol' },
      },
    ],
    ...overrides,
  };
}

const body = {
  supplierId: SUPPLIER,
  lines: [{ productId: PRODUCT, quantity: '12.500', unitCost: '18.2750' }],
};

describe('PurchaseOrdersService', () => {
  it('creates a draft order and computes the line total from quantity and cost', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(TENANT, USER, BRANCH, body);

    expect(created.status).toBe('DRAFT');
    expect(created.orderedAt).toBeNull();
    expect(created.total).toBe('228.44');
    expect(created.lines[0]).toMatchObject({
      productId: PRODUCT,
      quantity: '12.500',
      unitCost: '18.2750',
      lineTotal: '228.44',
    });
    expect(tx.purchaseOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        branchId: BRANCH,
        supplierId: SUPPLIER,
        status: 'DRAFT',
        createdBy: USER,
      }),
      select: expect.any(Object),
    });
    expect(tx.purchaseOrderLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          tenantId: TENANT,
          purchaseOrderId: ORDER,
          productId: PRODUCT,
        }),
      ],
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_order.created',
        entityType: 'purchase_order',
        entityId: ORDER,
        metadata: { supplierName: 'Nile Medical', lineCount: 1, total: '228.44' },
      }),
      tx,
    );
  });

  it('rounds a line total half-up to the cent', async () => {
    const tx = baseTx();
    const { service } = serviceWith(tx);

    const created = await service.create(TENANT, USER, BRANCH, {
      supplierId: SUPPLIER,
      lines: [{ productId: PRODUCT, quantity: '3.000', unitCost: '0.0050' }],
    });

    expect(created.lines[0].lineTotal).toBe('0.02');
  });

  it('refuses a supplier that is not in this pharmacy', async () => {
    const tx = baseTx({ supplier: { findFirst: jest.fn().mockResolvedValue(null) } });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, BRANCH, body)).rejects.toThrow(NotFoundException);
  });

  it('refuses a supplier that is switched off', async () => {
    const tx = baseTx({
      supplier: {
        findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Old', isActive: false }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, BRANCH, body)).rejects.toThrow(ConflictException);
  });

  it('refuses a product that is not in this pharmacy', async () => {
    const tx = baseTx({ product: { findMany: jest.fn().mockResolvedValue([]) } });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, BRANCH, body)).rejects.toThrow(NotFoundException);
  });

  it('refuses a branch that is not in this pharmacy', async () => {
    const tx = baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, BRANCH, body)).rejects.toThrow(NotFoundException);
    await expect(service.list(TENANT, BRANCH, {})).rejects.toThrow(NotFoundException);
    await expect(service.get(TENANT, BRANCH, ORDER)).rejects.toThrow(NotFoundException);
  });

  it('sends a draft and records the day it was sent', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ status: 'DRAFT' })
          .mockResolvedValueOnce(
            orderRow({ status: 'ORDERED', orderedAt: new Date('2026-12-23T18:00:00Z') }),
          ),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service, audit } = serviceWith(tx);

    const sent = await service.send(TENANT, USER, BRANCH, ORDER);

    expect(sent.status).toBe('ORDERED');
    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledWith({
      where: { id: ORDER, tenantId: TENANT, branchId: BRANCH, status: 'DRAFT' },
      data: { status: 'ORDERED', orderedAt: expect.any(Date) },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_order.sent',
        entityId: ORDER,
        metadata: { orderedAt: expect.any(String) },
      }),
      tx,
    );
  });

  it('refuses to send an order that is no longer a draft', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ status: 'ORDERED' }),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.send(TENANT, USER, BRANCH, ORDER)).rejects.toThrow(
      'Only a draft order can be sent; this one is ORDERED',
    );
    expect(tx.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to send when the order moved between the read and the write', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ status: 'DRAFT' }),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    });
    const { service, audit } = serviceWith(tx);

    await expect(service.send(TENANT, USER, BRANCH, ORDER)).rejects.toThrow(
      'The order changed while it was being sent; reload it and try again',
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('cancels a draft and keeps it', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ status: 'DRAFT' })
          .mockResolvedValueOnce(orderRow({ status: 'CANCELLED' })),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const { service, audit } = serviceWith(tx);

    const cancelled = await service.cancel(TENANT, USER, BRANCH, ORDER);

    expect(cancelled.status).toBe('CANCELLED');
    expect(tx.purchaseOrder.updateMany).toHaveBeenCalledWith({
      where: { id: ORDER, tenantId: TENANT, branchId: BRANCH, status: 'DRAFT' },
      data: { status: 'CANCELLED' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_order.cancelled',
        metadata: { from: 'DRAFT' },
      }),
      tx,
    );
  });

  it('refuses to cancel a sent order', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ status: 'ORDERED' }),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.cancel(TENANT, USER, BRANCH, ORDER)).rejects.toThrow(
      'Only a draft order can be cancelled; this one is ORDERED',
    );
  });

  it('treats an order that is not there as not found on send and cancel', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.send(TENANT, USER, BRANCH, ORDER)).rejects.toThrow(NotFoundException);
    await expect(service.cancel(TENANT, USER, BRANCH, ORDER)).rejects.toThrow(NotFoundException);
  });

  it('groups what is on order by supplier, ignoring drafts and cancellations', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: ORDER,
            supplierId: SUPPLIER,
            orderedAt: new Date('2026-12-20T09:00:00Z'),
            expectedAt: new Date('2026-12-27T00:00:00Z'),
            supplier: { name: 'Nile Medical' },
            lines: [
              { lineTotal: new Prisma.Decimal('228.44') },
              { lineTotal: new Prisma.Decimal('156.30') },
            ],
          },
          {
            id: '88888888-8888-7888-8888-888888888888',
            supplierId: SUPPLIER,
            orderedAt: new Date('2026-12-23T09:00:00Z'),
            expectedAt: new Date('2026-12-25T00:00:00Z'),
            supplier: { name: 'Nile Medical' },
            lines: [{ lineTotal: new Prisma.Decimal('10.00') }],
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const open = await service.open(TENANT, BRANCH);

    expect(open.orderCount).toBe(2);
    expect(open.total).toBe('394.74');
    expect(open.suppliers).toHaveLength(1);
    expect(open.suppliers[0]).toMatchObject({
      supplierId: SUPPLIER,
      supplierName: 'Nile Medical',
      orderCount: 2,
      total: '394.74',
    });
    expect(open.suppliers[0].oldestOrderedAt?.toISOString()).toBe('2026-12-20T09:00:00.000Z');
    expect(open.suppliers[0].earliestExpectedAt?.toISOString()).toBe('2026-12-25T00:00:00.000Z');
    expect(tx.purchaseOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: TENANT,
          branchId: BRANCH,
          status: { in: ['ORDERED', 'PARTIALLY_RECEIVED'] },
        },
      }),
    );
  });

  it('sorts suppliers by what they are owed, largest first', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: ORDER,
            supplierId: SUPPLIER,
            orderedAt: new Date('2026-12-20T09:00:00Z'),
            expectedAt: null,
            supplier: { name: 'Nile Medical' },
            lines: [{ lineTotal: new Prisma.Decimal('10.00') }],
          },
          {
            id: '88888888-8888-7888-8888-888888888888',
            supplierId: '99999999-9999-7999-8999-999999999999',
            orderedAt: new Date('2026-12-21T09:00:00Z'),
            expectedAt: null,
            supplier: { name: 'Ibn Sina' },
            lines: [{ lineTotal: new Prisma.Decimal('90.00') }],
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const open = await service.open(TENANT, BRANCH);

    expect(open.suppliers.map((row) => row.supplierName)).toEqual(['Ibn Sina', 'Nile Medical']);
    expect(open.total).toBe('100.00');
  });

  it('reports an empty picture when nothing is on order', async () => {
    const { service } = serviceWith(baseTx());

    const open = await service.open(TENANT, BRANCH);

    expect(open).toEqual({ branchId: BRANCH, orderCount: 0, total: '0.00', suppliers: [] });
  });

  it('rewrites a draft and recomputes its money', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ status: 'DRAFT' })
          .mockResolvedValueOnce(orderRow()),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([{ id: PRODUCT }, { id: OTHER_PRODUCT }]),
      },
    });
    const { service, audit } = serviceWith(tx);

    const rewritten = await service.replaceLines(TENANT, USER, BRANCH, ORDER, {
      lines: [{ productId: OTHER_PRODUCT, quantity: '2.000', unitCost: '5.1250' }],
    });

    expect(rewritten.id).toBe(ORDER);
    expect(tx.purchaseOrderLine.deleteMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT, purchaseOrderId: ORDER },
    });
    expect(tx.purchaseOrderLine.createMany).toHaveBeenCalledWith({
      data: [
        {
          tenantId: TENANT,
          purchaseOrderId: ORDER,
          productId: OTHER_PRODUCT,
          quantity: new Prisma.Decimal('2.000'),
          unitCost: new Prisma.Decimal('5.1250'),
          lineTotal: new Prisma.Decimal('10.25'),
        },
      ],
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_order.lines_changed',
        entityId: ORDER,
        metadata: { lineCount: 1, total: '10.25' },
      }),
      tx,
    );
  });

  it('refuses to rewrite an order that has been sent', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ status: 'ORDERED' }),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.replaceLines(TENANT, USER, BRANCH, ORDER, {
        lines: [{ productId: PRODUCT, quantity: '1.000', unitCost: '1.0000' }],
      }),
    ).rejects.toThrow('Only a draft order can be changed; this one is ORDERED');
    expect(tx.purchaseOrderLine.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses to rewrite a draft with a product from another pharmacy', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ status: 'DRAFT' }),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      product: { findMany: jest.fn().mockResolvedValue([]) },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.replaceLines(TENANT, USER, BRANCH, ORDER, {
        lines: [{ productId: OTHER_PRODUCT, quantity: '1.000', unitCost: '1.0000' }],
      }),
    ).rejects.toThrow(NotFoundException);
    expect(tx.purchaseOrderLine.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses an empty rewrite', async () => {
    const { service } = serviceWith(baseTx());

    await expect(
      service.replaceLines(TENANT, USER, BRANCH, ORDER, { lines: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('adds up the pharmacy picture across branches', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: ORDER,
            branchId: BRANCH,
            supplierId: SUPPLIER,
            orderedAt: new Date('2026-12-20T09:00:00Z'),
            expectedAt: null,
            supplier: { name: 'Nile Medical' },
            branch: { name: 'Main' },
            lines: [{ lineTotal: new Prisma.Decimal('100.00') }],
          },
          {
            id: '88888888-8888-7888-8888-888888888888',
            branchId: '99999999-9999-7999-8999-999999999999',
            supplierId: SUPPLIER,
            orderedAt: new Date('2026-12-21T09:00:00Z'),
            expectedAt: null,
            supplier: { name: 'Nile Medical' },
            branch: { name: 'Dokki' },
            lines: [{ lineTotal: new Prisma.Decimal('50.50') }],
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const open = await service.openAll(TENANT);

    expect(open.orderCount).toBe(2);
    expect(open.total).toBe('150.50');
    expect(open.suppliers).toHaveLength(1);
    expect(open.suppliers[0]).toMatchObject({
      supplierName: 'Nile Medical',
      orderCount: 2,
      total: '150.50',
    });
    expect(open.branches).toEqual([
      { branchId: BRANCH, branchName: 'Main', orderCount: 1, total: '100.00' },
      {
        branchId: '99999999-9999-7999-8999-999999999999',
        branchName: 'Dokki',
        orderCount: 1,
        total: '50.50',
      },
    ]);
    expect(tx.purchaseOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, status: { in: ['ORDERED', 'PARTIALLY_RECEIVED'] } },
      }),
    );
  });

  it('reports an empty pharmacy picture when nothing is on order', async () => {
    const { service } = serviceWith(baseTx());

    const open = await service.openAll(TENANT);

    expect(open).toEqual({ orderCount: 0, total: '0.00', suppliers: [], branches: [] });
  });

  it('reads an order that is not there as not found', async () => {
    const { service } = serviceWith(baseTx());

    await expect(service.get(TENANT, BRANCH, ORDER)).rejects.toThrow(NotFoundException);
  });

  it('lists the branch orders newest first with the order total', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: ORDER,
            branchId: BRANCH,
            supplierId: SUPPLIER,
            status: 'DRAFT',
            orderedAt: null,
            expectedAt: null,
            createdAt: new Date('2026-12-23T15:00:00Z'),
            supplier: { name: 'Nile Medical' },
            lines: [
              { lineTotal: new Prisma.Decimal('100.10') },
              { lineTotal: new Prisma.Decimal('28.34') },
            ],
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT, BRANCH, { limit: '10' });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: ORDER, supplierName: 'Nile Medical', total: '128.44' });
    expect(rows[0].lineCount).toBe(2);
    expect(tx.purchaseOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, branchId: BRANCH },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    );
  });
});
