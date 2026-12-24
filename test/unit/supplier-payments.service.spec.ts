import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { SupplierPaymentsService } from '../../src/supplier-payments/supplier-payments.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const INVOICE = '99999999-9999-7999-8999-999999999999';
const PAYMENT = '12121212-1212-7212-8212-121212121212';

interface Tx {
  supplier: { findFirst: jest.Mock };
  purchaseInvoice: { findFirst: jest.Mock };
  supplierPayment: { create: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock };
}

function serviceWith(tx: Tx): {
  service: SupplierPaymentsService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return {
    service: new SupplierPaymentsService(tenantPrisma, audit as unknown as AuditService),
    audit,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT,
    supplierId: SUPPLIER,
    purchaseInvoiceId: INVOICE,
    amount: new Prisma.Decimal('228.44'),
    paidOn: new Date('2026-12-24T00:00:00.000Z'),
    method: 'bank transfer',
    reference: 'TRF-778',
    note: null,
    createdAt: new Date('2026-12-24T21:00:00Z'),
    supplier: { name: 'Nile Medical' },
    invoice: { invoiceNumber: 'INV-1042' },
    ...overrides,
  };
}

function baseTx(overrides: Partial<Tx> = {}): Tx {
  return {
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Nile Medical' }) },
    purchaseInvoice: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: INVOICE, supplierId: SUPPLIER, invoiceNumber: 'INV-1042' }),
    },
    supplierPayment: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(row()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

const body = {
  supplierId: SUPPLIER,
  purchaseInvoiceId: INVOICE,
  amount: '228.44',
  paidOn: '2026-12-24',
  method: 'bank transfer',
  reference: 'TRF-778',
};

describe('SupplierPaymentsService', () => {
  it('records a payment against an invoice and audits it', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(TENANT, USER, body);

    expect(created).toMatchObject({
      supplierName: 'Nile Medical',
      invoiceNumber: 'INV-1042',
      amount: '228.44',
      method: 'bank transfer',
    });
    expect(tx.supplierPayment.create).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT,
        supplierId: SUPPLIER,
        purchaseInvoiceId: INVOICE,
        amount: new Prisma.Decimal('228.44'),
        paidOn: new Date('2026-12-24T00:00:00.000Z'),
        method: 'bank transfer',
        reference: 'TRF-778',
        note: null,
        createdBy: USER,
      },
      select: expect.any(Object),
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier_payment.created',
        entityId: PAYMENT,
        metadata: {
          supplierName: 'Nile Medical',
          amount: '228.44',
          invoiceNumber: 'INV-1042',
          method: 'bank transfer',
        },
      }),
      tx,
    );
  });

  it('refuses an invoice that belongs to another supplier', async () => {
    const tx = baseTx({
      purchaseInvoice: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: INVOICE, supplierId: 'another', invoiceNumber: 'INV-9' }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toThrow(
      'The purchase invoice belongs to another supplier',
    );
  });

  it('refuses a supplier or invoice that is not in this pharmacy', async () => {
    const noSupplier = serviceWith(
      baseTx({ supplier: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noSupplier.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);

    const noInvoice = serviceWith(
      baseTx({ purchaseInvoice: { findFirst: jest.fn().mockResolvedValue(null) } }),
    ).service;
    await expect(noInvoice.create(TENANT, USER, body)).rejects.toThrow(NotFoundException);
  });

  it('records a payment that settles no particular invoice', async () => {
    const tx = baseTx({
      supplierPayment: {
        create: jest.fn().mockResolvedValue(row({ purchaseInvoiceId: null, invoice: null })),
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const created = await service.create(TENANT, USER, { ...body, purchaseInvoiceId: undefined });

    expect(created.purchaseInvoiceId).toBeNull();
    expect(created.invoiceNumber).toBeNull();
  });

  it('reads a payment that is not there as not found', async () => {
    const tx = baseTx({
      supplierPayment: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.get(TENANT, PAYMENT)).rejects.toThrow(NotFoundException);
  });

  it('lists a supplier payments newest paid day first', async () => {
    const tx = baseTx({
      supplierPayment: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([row()]),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT, { supplierId: SUPPLIER, limit: '10' });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: '228.44', invoiceNumber: 'INV-1042' });
    expect(tx.supplierPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, supplierId: SUPPLIER },
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        take: 10,
      }),
    );
  });

  it('reports a conflict as a conflict, not as a crash', async () => {
    const tx = baseTx({
      purchaseInvoice: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: INVOICE, supplierId: 'other', invoiceNumber: 'INV-1' }),
      },
    });
    const { service, audit } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });
});
