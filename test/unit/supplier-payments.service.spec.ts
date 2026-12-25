import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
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
  supplierPaymentAllocation: {
    create: jest.Mock;
    findMany: jest.Mock;
    aggregate: jest.Mock;
    groupBy: jest.Mock;
  };
  purchaseCreditNote: { aggregate: jest.Mock };
  $queryRaw: jest.Mock;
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

function allocationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '14141414-1414-7414-8414-141414141414',
    paymentId: PAYMENT,
    purchaseInvoiceId: INVOICE,
    amount: new Prisma.Decimal('100.00'),
    createdAt: new Date('2026-12-24T21:05:00Z'),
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
        total: new Prisma.Decimal('500.00'),
      }),
    },
    supplierPayment: {
      create: jest.fn().mockResolvedValue(row()),
      findFirst: jest.fn().mockResolvedValue(row()),
      findMany: jest.fn().mockResolvedValue([]),
    },
    supplierPaymentAllocation: {
      create: jest.fn().mockResolvedValue(allocationRow()),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    purchaseCreditNote: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: PAYMENT }]),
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

  describe('allocations', () => {
    const invoice = {
      id: INVOICE,
      supplierId: SUPPLIER,
      invoiceNumber: 'INV-1042',
      total: new Prisma.Decimal('1000.00'),
    };

    function allocateTx(overrides: Partial<Tx> = {}): Tx {
      return baseTx({
        purchaseInvoice: { findFirst: jest.fn().mockResolvedValue(invoice) },
        ...overrides,
      });
    }

    it('settles an invoice with an unallocated payment and audits it', async () => {
      const tx = allocateTx();
      const { service, audit } = serviceWith(tx);

      const created = await service.allocate(TENANT, USER, PAYMENT, {
        purchaseInvoiceId: INVOICE,
        amount: '100.00',
      });

      expect(created).toMatchObject({
        paymentId: PAYMENT,
        purchaseInvoiceId: INVOICE,
        invoiceNumber: 'INV-1042',
        amount: '100.00',
      });
      expect(tx.supplierPaymentAllocation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tenantId: TENANT,
            paymentId: PAYMENT,
            purchaseInvoiceId: INVOICE,
            amount: new Prisma.Decimal('100.00'),
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'supplier_payment.allocated',
          entityId: PAYMENT,
          metadata: {
            supplierName: 'Nile Medical',
            invoiceNumber: 'INV-1042',
            amount: '100.00',
            paymentAmount: '228.44',
          },
        }),
        tx,
      );
    });

    it('refuses an allocation larger than what is left of the payment', async () => {
      const tx = allocateTx({
        supplierPaymentAllocation: {
          create: jest.fn(),
          findMany: jest.fn(),
          aggregate: jest
            .fn()
            .mockResolvedValue({ _sum: { amount: new Prisma.Decimal('200.00') } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      await expect(
        service.allocate(TENANT, USER, PAYMENT, {
          purchaseInvoiceId: INVOICE,
          amount: '50.00',
        }),
      ).rejects.toThrow('A payment of 228.44 has 28.44 left to allocate');
      expect(tx.supplierPaymentAllocation.create).not.toHaveBeenCalled();
    });

    it('refuses an invoice that belongs to another supplier', async () => {
      const tx = allocateTx({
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

      await expect(
        service.allocate(TENANT, USER, PAYMENT, {
          purchaseInvoiceId: INVOICE,
          amount: '10.00',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('refuses a payment that is not there', async () => {
      const tx = allocateTx({
        supplierPayment: {
          create: jest.fn(),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn(),
        },
        $queryRaw: jest.fn().mockResolvedValue([]),
      });
      const { service } = serviceWith(tx);

      await expect(
        service.allocate(TENANT, USER, PAYMENT, {
          purchaseInvoiceId: INVOICE,
          amount: '10.00',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('refuses an allocation of nothing', async () => {
      const { service } = serviceWith(allocateTx());

      const refused = service.allocate(TENANT, USER, PAYMENT, {
        purchaseInvoiceId: INVOICE,
        amount: '0.00',
      });
      await expect(refused).rejects.toBeInstanceOf(BadRequestException);
      await refused.catch((error: BadRequestException) => {
        expect(error.getResponse()).toMatchObject({
          message: ['amount must be greater than zero'],
        });
      });
    });

    it('reads a payment back with what it has settled and what is left', async () => {
      const tx = baseTx({
        supplierPaymentAllocation: {
          create: jest.fn(),
          findMany: jest.fn(),
          aggregate: jest
            .fn()
            .mockResolvedValue({ _sum: { amount: new Prisma.Decimal('200.00') } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const payment = await service.get(TENANT, PAYMENT);

      expect(payment.allocatedTotal).toBe('200.00');
      expect(payment.unallocated).toBe('28.44');
    });

    it('lists the invoices a payment settled', async () => {
      const tx = baseTx({
        supplierPaymentAllocation: {
          create: jest.fn(),
          findMany: jest.fn().mockResolvedValue([allocationRow()]),
          aggregate: jest.fn(),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const rows = await service.listAllocations(TENANT, PAYMENT);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ invoiceNumber: 'INV-1042', amount: '100.00' });
    });
  });

  describe('the invoice ceiling', () => {
    it('refuses an allocation larger than what the invoice still owes', async () => {
      const tx = baseTx({
        purchaseInvoice: {
          findFirst: jest.fn().mockResolvedValue({
            id: INVOICE,
            supplierId: SUPPLIER,
            invoiceNumber: 'INV-1042',
            total: new Prisma.Decimal('100.00'),
          }),
        },
        supplierPaymentAllocation: {
          create: jest.fn(),
          findMany: jest.fn(),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('80.00') } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      await expect(
        service.allocate(TENANT, USER, PAYMENT, {
          purchaseInvoiceId: INVOICE,
          amount: '50.00',
        }),
      ).rejects.toThrow(
        'An allocation of 50.00 is larger than the 20.00 still owed on invoice INV-1042',
      );
      expect(tx.supplierPaymentAllocation.create).not.toHaveBeenCalled();
    });

    it('counts a credit note against what the invoice owes', async () => {
      const tx = baseTx({
        purchaseInvoice: {
          findFirst: jest.fn().mockResolvedValue({
            id: INVOICE,
            supplierId: SUPPLIER,
            invoiceNumber: 'INV-1042',
            total: new Prisma.Decimal('100.00'),
          }),
        },
        purchaseCreditNote: {
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: new Prisma.Decimal('60.00') } }),
        },
        supplierPaymentAllocation: {
          create: jest.fn().mockResolvedValue(allocationRow()),
          findMany: jest.fn(),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      await expect(
        service.allocate(TENANT, USER, PAYMENT, {
          purchaseInvoiceId: INVOICE,
          amount: '50.00',
        }),
      ).rejects.toThrow(
        'An allocation of 50.00 is larger than the 40.00 still owed on invoice INV-1042',
      );
    });

    it('settles a payment only up to what the invoice owes and leaves the rest unallocated', async () => {
      const tx = baseTx({
        purchaseInvoice: {
          findFirst: jest.fn().mockResolvedValue({
            id: INVOICE,
            supplierId: SUPPLIER,
            invoiceNumber: 'INV-1042',
            total: new Prisma.Decimal('100.00'),
          }),
        },
        supplierPaymentAllocation: {
          create: jest.fn().mockResolvedValue(allocationRow()),
          findMany: jest.fn(),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const created = await service.create(TENANT, USER, body);

      expect(tx.supplierPaymentAllocation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amount: new Prisma.Decimal('100.00') }),
        }),
      );
      expect(created.amount).toBe('228.44');
      expect(created.allocatedTotal).toBe('100.00');
      expect(created.unallocated).toBe('128.44');
    });

    it('allocates nothing when the invoice is already settled', async () => {
      const tx = baseTx({
        purchaseInvoice: {
          findFirst: jest.fn().mockResolvedValue({
            id: INVOICE,
            supplierId: SUPPLIER,
            invoiceNumber: 'INV-1042',
            total: new Prisma.Decimal('100.00'),
          }),
        },
        supplierPaymentAllocation: {
          create: jest.fn(),
          findMany: jest.fn(),
          aggregate: jest
            .fn()
            .mockResolvedValue({ _sum: { amount: new Prisma.Decimal('100.00') } }),
          groupBy: jest.fn(),
        },
      });
      const { service } = serviceWith(tx);

      const created = await service.create(TENANT, USER, body);

      expect(tx.supplierPaymentAllocation.create).not.toHaveBeenCalled();
      expect(created.allocatedTotal).toBe('0.00');
      expect(created.unallocated).toBe('228.44');
    });
  });
});
