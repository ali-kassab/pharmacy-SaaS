import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { CustomersService } from '../../src/customers/customers.service';
import { TenantContext } from '../../src/tenant/tenant-context';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const USER = 'user-1';
const CUSTOMER = '11111111-1111-7111-8111-111111111111';

const context: TenantContext = { tenantId: TENANT, userId: USER };

function serviceWith(tx: Record<string, unknown>): {
  service: CustomersService;
  audit: { record: jest.Mock };
} {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: jest.fn().mockResolvedValue({ id: 'audit-1' }) };
  return { service: new CustomersService(tenantPrisma, audit as unknown as AuditService), audit };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: CUSTOMER,
    name: 'Mona Hassan',
    phone: '01010044102',
    email: null,
    note: null,
    createdAt: new Date('2026-12-22T10:00:00Z'),
    updatedAt: new Date('2026-12-22T10:00:00Z'),
    ...overrides,
  };
}

function baseTx(overrides: Record<string, unknown> = {}) {
  return {
    customer: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(row()),
      update: jest.fn().mockResolvedValue(row({ name: 'Mona H' })),
    },
    ...overrides,
  };
}

describe('CustomersService', () => {
  it('creates a customer and records it without their contact details', async () => {
    const tx = baseTx();
    const { service, audit } = serviceWith(tx);

    const created = await service.create(context, { name: 'Mona Hassan', phone: '01010044102' });

    expect(created.id).toBe(CUSTOMER);
    expect(tx.customer.create).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT,
        name: 'Mona Hassan',
        phone: '01010044102',
        email: null,
        note: null,
      },
      select: expect.any(Object),
    });
    expect(audit.record).toHaveBeenCalledWith(
      {
        tenantId: TENANT,
        actorUserId: USER,
        action: 'customer.created',
        entityType: 'customer',
        entityId: CUSTOMER,
        metadata: { name: 'Mona Hassan' },
      },
      tx,
    );
  });

  it('refuses a second customer with the same phone in the same pharmacy', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    const tx = baseTx({
      customer: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn().mockRejectedValue(conflict),
        update: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    await expect(
      service.create(context, { name: 'Mona again', phone: '01010044102' }),
    ).rejects.toThrow(ConflictException);
  });

  it('lists the customers of the pharmacy by name', async () => {
    const tx = baseTx({
      customer: {
        findMany: jest.fn().mockResolvedValue([row()]),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    });
    const { service } = serviceWith(tx);

    const rows = await service.list(TENANT);

    expect(rows).toHaveLength(1);
    expect(tx.customer.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT },
      orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      select: expect.any(Object),
    });
  });

  it('refuses a customer that is not in this pharmacy', async () => {
    const { service } = serviceWith(baseTx());

    await expect(service.get(TENANT, CUSTOMER)).rejects.toThrow(NotFoundException);
    await expect(service.update(context, CUSTOMER, { name: 'X' })).rejects.toThrow(
      NotFoundException,
    );
  });

  it('records which fields changed, not their values', async () => {
    const tx = baseTx({
      customer: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row()),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ name: 'Mona H', phone: '01099998888' })),
      },
    });
    const { service, audit } = serviceWith(tx);

    await service.update(context, CUSTOMER, { name: 'Mona H', phone: '01099998888' });

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'customer.updated',
        metadata: { changed: ['name', 'phone'] },
      }),
      tx,
    );
  });

  it('clears an email when asked', async () => {
    const tx = baseTx({
      customer: {
        findMany: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(row({ email: 'mona@example.test' })),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue(row({ email: null })),
      },
    });
    const { service } = serviceWith(tx);

    await service.update(context, CUSTOMER, { email: null });

    expect(tx.customer.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { email: null } }),
    );
  });
});
