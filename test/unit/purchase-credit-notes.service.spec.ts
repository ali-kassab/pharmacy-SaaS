import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { PurchaseCreditNotesService } from '../../src/purchase-credit-notes/purchase-credit-notes.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const SUPPLIER = '33333333-3333-7333-8333-333333333333';
const INVOICE = '99999999-9999-7999-8999-999999999999';
const CREDIT = '13131313-1313-7313-8313-131313131313';

interface Tx {
  supplier: { findFirst: jest.Mock };
  purchaseInvoice: { findFirst: jest.Mock };
  purchaseCreditNote: {
    create: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    aggregate: jest.Mock;
  };
}

function serviceWith(tx: Tx): {
  service: PurchaseCreditNotesService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return {
    service: new PurchaseCreditNotesService(tenantPrisma, audit as unknown as AuditService),
    audit,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: CREDIT,
    supplierId: SUPPLIER,
    purchaseInvoiceId: INVOICE,
    creditNumber: 'CN-11',
    issuedOn: new Date('2026-12-25T00:00:00.000Z'),
    amount: new Prisma.Decimal('50.00'),
    reason: 'damaged in transit',
    createdAt: new Date('2026-12-25T00:10:00Z'),
    supplier: { name: 'Nile Medical' },
    invoice: { invoiceNumber: 'INV-1042' },
    ...overrides,
  };
}

function baseTx(overrides: Partial<Tx> = {}): Tx {
  return {
    supplier: { findFirst: jest.fn().mockResolvedValue({ id: SUPPLIER, name: 'Nile Medical' }) },
    purchaseInvoice: {
      findFirst: jest.fn().mockResolvedValue({
        id: INVOICE,
        supplierId: SUPPLIER,
        invoiceNumber: 'INV-1042',
        total: new Prisma.Decimal('200.00'),
      }),
    },
    purchaseCreditNote: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(row()),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('0') } }),
    },
    ...overrides,
  };
}

const body = {
  supplierId: SUPPLIER,
  purchaseInvoiceId: INVOICE,
  creditNumber: 'CN-11',
  issuedOn: '2026-12-25',
  amount: '50.00',
  reason: 'damaged in transit',
};

describe('PurchaseCreditNotesService', () => {
  it('records a credit note against an invoice and audits it with the reason', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(TENANT, USER, body);

    expect(created).toMatchObject({
      creditNumber: 'CN-11',
      amount: '50.00',
      invoiceNumber: 'INV-1042',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'purchase_credit_note.created',
        metadata: {
          supplierName: 'Nile Medical',
          invoiceNumber: 'INV-1042',
          creditNumber: 'CN-11',
          amount: '50.00',
          reason: 'damaged in transit',
        },
      }),
      tx,
    );
  });

  it('refuses a credit larger than what is left on the invoice', async () => {
    const tx = baseTx({
      purchaseCreditNote: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('180.00') } }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, { ...body, amount: '50.00' })).rejects.toThrow(
      'A credit of 50.00 is larger than the 20.00 left on invoice INV-1042',
    );
  });

  it('refuses an invoice that belongs to another supplier', async () => {
    const tx = baseTx({
      purchaseInvoice: {
        findFirst: jest.fn().mockResolvedValue({
          id: INVOICE,
          supplierId: 'another',
          invoiceNumber: 'INV-9',
          total: new Prisma.Decimal('10.00'),
        }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toThrow(
      'The purchase invoice belongs to another supplier',
    );
  });

  it('refuses a supplier credit number already recorded', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const tx = baseTx({
      purchaseCreditNote: {
        create: jest.fn().mockRejectedValue(conflict),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('0') } }),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(TENANT, USER, body)).rejects.toThrow(ConflictException);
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

  it('lists credit notes newest issued day first and reads one back', async () => {
    const tx = baseTx({
      purchaseCreditNote: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row()),
        findMany: jest.fn().mockResolvedValue([row()]),
        aggregate: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT, { supplierId: SUPPLIER, limit: '10' });
    expect(rows).toHaveLength(1);
    expect(tx.purchaseCreditNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, supplierId: SUPPLIER },
        orderBy: [{ issuedOn: 'desc' }, { createdAt: 'desc' }],
        take: 10,
      }),
    );

    await expect(service.get(TENANT, CREDIT)).resolves.toMatchObject({ amount: '50.00' });
  });

  it('reads a credit note that is not there as not found', async () => {
    const tx = baseTx({
      purchaseCreditNote: {
        create: jest.fn(),
        findMany: jest.fn(),
        aggregate: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.get(TENANT, CREDIT)).rejects.toThrow(NotFoundException);
  });
});
