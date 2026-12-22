import { BadRequestException } from '@nestjs/common';
import { AuditQueryService } from '../../src/audit/audit-query.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const TENANT = 'tenant-1';
const ENTITY = '11111111-1111-7111-8111-111111111111';

function serviceWith(tx: Record<string, unknown>): {
  service: AuditQueryService;
  findMany: jest.Mock;
} {
  const findMany = (tx.auditLog as { findMany: jest.Mock }).findMany;
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  return { service: new AuditQueryService(tenantPrisma), findMany };
}

function baseTx(rows: unknown[] = []) {
  return { auditLog: { findMany: jest.fn().mockResolvedValue(rows) } };
}

describe('AuditQueryService', () => {
  it('reads the history of one record, newest first', async () => {
    const tx = baseTx([
      {
        id: 'audit-2',
        action: 'product.updated',
        entityType: 'product',
        entityId: ENTITY,
        branchId: null,
        actorUserId: 'user-1',
        metadata: { changes: { sellPrice: { from: '10.0000', to: '12.0000' } } },
        createdAt: new Date('2026-12-22T10:00:00Z'),
      },
    ]);
    const { service, findMany } = serviceWith(tx);

    const rows = await service.forEntity(TENANT, 'product', ENTITY, {});

    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('product.updated');
    expect(findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT, entityType: 'product', entityId: ENTITY },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: expect.any(Object),
    });
  });

  it('honours the limit', async () => {
    const tx = baseTx([]);
    const { service, findMany } = serviceWith(tx);

    await service.forEntity(TENANT, 'customer', ENTITY, { limit: '5' });

    expect(findMany.mock.calls[0][0].take).toBe(5);
  });

  it('refuses a malformed entity type before it reaches the database', async () => {
    const tx = baseTx([]);
    const { service, findMany } = serviceWith(tx);

    await expect(service.forEntity(TENANT, 'Product', ENTITY, {})).rejects.toThrow(
      BadRequestException,
    );
    expect(findMany).not.toHaveBeenCalled();
  });

  it('returns an empty history for a record this pharmacy never touched', async () => {
    const { service } = serviceWith(baseTx([]));

    expect(await service.forEntity(TENANT, 'sale', ENTITY, {})).toEqual([]);
  });
});
