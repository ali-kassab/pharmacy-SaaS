import { ConflictException, NotFoundException } from '@nestjs/common';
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

function serviceWith(tx: Record<string, unknown>): {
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

function baseTx(overrides: Record<string, unknown> = {}) {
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
    },
    purchaseOrderLine: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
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

  it('reads an order that is not there as not found', async () => {
    const { service } = serviceWith(baseTx());

    await expect(service.get(TENANT, BRANCH, ORDER)).rejects.toThrow(NotFoundException);
  });

  it('lists the branch orders newest first with the order total', async () => {
    const tx = baseTx({
      purchaseOrder: {
        create: jest.fn(),
        findFirst: jest.fn(),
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
