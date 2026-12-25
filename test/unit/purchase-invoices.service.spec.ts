import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { PurchaseInvoicesService } from '../../src/purchase-invoices/purchase-invoices.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const BRANCH = '66666666-6666-7666-8666-666666666666';
const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const PRODUCT = '44444444-4444-7444-8444-444444444444';
const ORDER = '77777777-7777-7777-8777-777777777777';
const INVOICE = '99999999-9999-7999-8999-999999999999';

interface Tx {
  branch: { findFirst: jest.Mock };
  supplier: { findFirst: jest.Mock };
  purchaseOrder: { findFirst: jest.Mock };
  product: { findMany: jest.Mock };
  purchaseInvoice: { create: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock };
  purchaseInvoiceLine: { createMany: jest.Mock };
  supplierPaymentAllocation: { aggregate: jest.Mock };
  purchaseCreditNote: { aggregate: jest.Mock };
}

function serviceWith(tx: Tx): { service: PurchaseInvoicesService; audit: { record: jest.Mock } } {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return {
    service: new PurchaseInvoicesService(tenantPrisma, audit as unknown as AuditService),
    audit,
  };
}

function invoiceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: INVOICE,
    branchId: BRANCH,
    supplierId: SUPPLIER,
    purchaseOrderId: null,
    invoiceNumber: 'INV-1042',
    invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
    dueDate: null,
    subtotal: new Prisma.Decimal('228.44'),
    discountTotal: new Prisma.Decimal('0.00'),
    taxTotal: new Prisma.Decimal('0.00'),
    total: new Prisma.Decimal('228.44'),
    note: null,
    createdAt: new Date('2026-12-24T18:00:00Z'),
    branch: { name: 'Main' },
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

function baseTx(overrides: Partial<Tx> = {}): Tx {
  return {
    branch: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH }) },
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Nile Medical' }) },
    purchaseOrder: { findFirst: jest.fn().mockResolvedValue({ id: ORDER, supplierId: SUPPLIER }) },
    product: { findMany: jest.fn().mockResolvedValue([{ id: PRODUCT, name: 'Panadol' }]) },
    purchaseInvoice: {
      create: jest
        .fn()
        .mockResolvedValue({ id: INVOICE, createdAt: new Date('2026-12-24T18:00:00Z') }),
      findFirst: jest.fn().mockResolvedValue(invoiceRow()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    purchaseInvoiceLine: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    supplierPaymentAllocation: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('0') } }),
    },
    purchaseCreditNote: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('0') } }),
    },
    ...overrides,
  };
}

const body = {
  branchId: BRANCH,
  supplierId: SUPPLIER,
  invoiceNumber: 'INV-1042',
  invoiceDate: '2026-12-24',
  lines: [{ productId: PRODUCT, quantity: '12.500', unitCost: '18.2750' }],
};

describe('PurchaseInvoicesService', () => {
  it('records an invoice and computes the money from the lines', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(TENANT, USER, {
      ...body,
      discountTotal: '8.44',
      taxTotal: '33.00',
    });

    expect(created.total).toBe('228.44');
    expect(tx.purchaseInvoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        branchId: BRANCH,
        supplierId: SUPPLIER,
        invoiceNumber: 'INV-1042',
        subtotal: new Prisma.Decimal('228.44'),
        discountTotal: new Prisma.Decimal('8.44'),
        taxTotal: new Prisma.Decimal('33.00'),
        total: new Prisma.Decimal('253.00'),
        createdBy: USER,
      }),
      select: expect.any(Object),
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_invoice.created',
        entityId: INVOICE,
        metadata: {
          supplierName: 'Nile Medical',
          invoiceNumber: 'INV-1042',
          total: '253.00',
          lineCount: 1,
        },
      }),
      tx,
    );
  });

  it('refuses a discount larger than the subtotal', async () => {
    const { service } = serviceWith(baseTx());

    await expect(
      service.create(TENANT, USER, { ...body, discountTotal: '500.00' }),
    ).rejects.toThrow(ConflictException);
  });

  it('refuses a supplier number that is already recorded', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const tx = baseTx({
      purchaseInvoice: {
        create: jest.fn().mockRejectedValue(conflict),
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toThrow(ConflictException);
  });

  it('refuses a branch, supplier, order or product from another pharmacy', async () => {
    const noBranch = serviceWith(
      baseTx({ branch: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noBranch.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);

    const noSupplier = serviceWith(
      baseTx({ supplier: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noSupplier.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);

    const noProduct = serviceWith(
      baseTx({ product: { findMany: jest.fn().mockResolvedValue([]) } }),
    ).service;
    await expect(noProduct.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);
  });

  it('refuses an order that belongs to another supplier', async () => {
    const tx = baseTx({
      purchaseOrder: {
        findFirst: jest.fn().mockResolvedValue({ id: ORDER, supplierId: 'another-supplier' }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, { ...body, purchaseOrderId: ORDER })).rejects.toThrow(
      'The purchase order belongs to another supplier',
    );
  });

  it('reads an invoice that is not there as not found', async () => {
    const tx = baseTx({
      purchaseInvoice: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.get(TENANT, INVOICE)).rejects.toThrow(NotFoundException);
  });

  it('lists a supplier invoices newest first with their totals', async () => {
    const tx = baseTx({
      purchaseInvoice: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: INVOICE,
            supplierId: SUPPLIER,
            branchId: BRANCH,
            invoiceNumber: 'INV-1042',
            invoiceDate: new Date('2026-12-24T00:00:00.000Z'),
            dueDate: null,
            total: new Prisma.Decimal('228.44'),
            supplier: { name: 'Nile Medical' },
            _count: { lines: 1 },
          },
        ]),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT, { supplierId: SUPPLIER, limit: '10' });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      invoiceNumber: 'INV-1042',
      supplierName: 'Nile Medical',
      total: '228.44',
      lineCount: 1,
    });
    expect(tx.purchaseInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, supplierId: SUPPLIER },
        orderBy: { invoiceDate: 'desc' },
        take: 10,
      }),
    );
  });
});
