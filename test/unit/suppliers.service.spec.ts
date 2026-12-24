import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { SuppliersService } from '../../src/suppliers/suppliers.service';
import { TenantContext } from '../../src/tenant/tenant-context';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const SUPPLIER = '22222222-2222-7222-8222-222222222222';

const context: TenantContext = { tenantId: TENANT, userId: USER };

function serviceWith(tx: Record<string, unknown>): {
  service: SuppliersService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return { service: new SuppliersService(tenantPrisma, audit as unknown as AuditService), audit };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: SUPPLIER,
    name: 'Nile Medical',
    phone: null,
    email: null,
    note: null,
    isActive: true,
    createdAt: new Date('2026-12-23T10:00:00Z'),
    updatedAt: new Date('2026-12-23T10:00:00Z'),
    ...overrides,
  };
}

function baseTx(overrides: Record<string, unknown> = {}) {
  return {
    supplier: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(row()),
      update: jest.fn().mockResolvedValue(row({ name: 'Nile Medical Co' })),
    },
    ...overrides,
  };
}

describe('SuppliersService', () => {
  it('creates a supplier and records it without the contact details', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(context, {
      name: 'Nile Medical',
      phone: '0223456789',
      email: 'sales@nilemedical.example',
    });

    expect(created.id).toBe(SUPPLIER);
    expect(tx.supplier.create).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT,
        name: 'Nile Medical',
        phone: '0223456789',
        email: 'sales@nilemedical.example',
        note: null,
      },
      select: expect.any(Object),
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        actorUserId: USER,
        action: 'supplier.created',
        entityType: 'supplier',
        entityId: SUPPLIER,
        metadata: { name: 'Nile Medical' },
      },
      tx,
    );
  });

  it('refuses a second supplier with the same name in the same pharmacy', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const tx = baseTx({
      supplier: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn().mockRejectedValue(conflict),
        update: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(service.create(context, { name: 'Nile Medical' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('lists the suppliers of the pharmacy by name', async () => {
    const tx = baseTx({
      supplier: {
        findMany: jest.fn().mockResolvedValue([row()]),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT);

    expect(rows).toHaveLength(1);
    expect(tx.supplier.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      select: expect.any(Object),
    });
  });

  it('refuses a supplier that is not in this pharmacy', async () => {
    const { service } = serviceWith(baseTx());

    await expect(service.get(TENANT, SUPPLIER)).rejects.toThrow(NotFoundException);
    await expect(service.update(context, SUPPLIER, { name: 'X' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('records which fields changed, not their values', async () => {
    const tx = baseTx({
      supplier: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row()),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ name: 'Nile Medical Co', phone: '0223456789' })),
      },
    });
    const { service, audit } = serviceWith(tx);

    await service.update(context, SUPPLIER, { name: 'Nile Medical Co', phone: '0223456789' });

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier.updated',
        metadata: { changed: ['name', 'phone'] },
      }),
      tx,
    );
  });

  it('switches a supplier off without deleting it', async () => {
    const tx = baseTx({
      supplier: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row()),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ isActive: false })),
      },
    });
    const { service, audit } = serviceWith(tx);

    const updated = await service.update(context, SUPPLIER, { isActive: false });

    expect(updated.isActive).toBe(false);
    expect(tx.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SUPPLIER }, data: { isActive: false } }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { changed: ['isActive'] } }),
      tx,
    );
  });

  it('shows one supplier with what is on the way and what they charge now', async () => {
    const tx = {
      ...baseTx(),
      supplier: {
        ...baseTx().supplier,
        findFirst: jest.fn().mockResolvedValue(row()),
      },
      purchaseOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'order-1',
            branchId: 'branch-1',
            status: 'ORDERED',
            orderedAt: new Date('2026-12-20T09:00:00Z'),
            expectedAt: null,
            branch: { name: 'Main' },
            lines: [
              { lineTotal: new Prisma.Decimal('100.10') },
              { lineTotal: new Prisma.Decimal('28.34') },
            ],
          },
        ]),
      },
      supplierPriceQuote: {
        findMany: jest.fn().mockResolvedValue([
          {
            productId: 'product-1',
            unitCost: new Prisma.Decimal('19.0000'),
            quotedOn: new Date('2026-12-24T00:00:00Z'),
            validUntil: null,
            product: { name: 'Panadol' },
          },
          {
            productId: 'product-1',
            unitCost: new Prisma.Decimal('18.0000'),
            quotedOn: new Date('2026-12-01T00:00:00Z'),
            validUntil: null,
            product: { name: 'Panadol' },
          },
        ]),
      },
    };
    const { service } = serviceWith(tx as unknown as Record<string, unknown>);

    const overview = await service.overview(TENANT, SUPPLIER);

    expect(overview.supplier.name).toBe('Nile Medical');
    expect(overview.openOrders.orderCount).toBe(1);
    expect(overview.openOrders.total).toBe('128.44');
    expect(overview.openOrders.orders[0]).toMatchObject({
      branchName: 'Main',
      lineCount: 2,
      total: '128.44',
    });
    // The newer quote stands; the older one for the same product is history.
    expect(overview.currentPrices).toEqual([
      {
        productId: 'product-1',
        productName: 'Panadol',
        unitCost: '19.0000',
        quotedOn: new Date('2026-12-24T00:00:00Z'),
        validUntil: null,
      },
    ]);
  });

  it('refuses the overview of a supplier that is not in this pharmacy', async () => {
    const { service } = serviceWith(baseTx() as unknown as Record<string, unknown>);

    await expect(service.overview(TENANT, SUPPLIER)).rejects.toThrow(NotFoundException);
  });

  it('clears a phone number when asked', async () => {
    const tx = baseTx({
      supplier: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row({ phone: '0223456789' })),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ phone: null })),
      },
    });
    const { service } = serviceWith(tx);

    await service.update(context, SUPPLIER, { phone: null });

    expect(tx.supplier.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { phone: null } }),
    );
  });
});
