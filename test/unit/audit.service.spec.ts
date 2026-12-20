import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';

function prismaWithCreate(create: jest.Mock): PrismaService {
  return { auditLog: { create } } as unknown as PrismaService;
}

describe('AuditService', () => {
  it('writes the entry it is given and returns the new id', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'audit-1' });
    const service = new AuditService(prismaWithCreate(create));

    const result = await service.record({
      tenantId: 'tenant-1',
      action: 'membership.created',
      entityType: 'membership',
      entityId: 'membership-1',
      actorUserId: 'user-1',
      branchId: 'branch-1',
      metadata: { role: 'Owner' },
    });

    expect(result).toEqual({ id: 'audit-1' });
    expect(create).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-1',
        actorUserId: 'user-1',
        branchId: 'branch-1',
        action: 'membership.created',
        entityType: 'membership',
        entityId: 'membership-1',
        metadata: { role: 'Owner' },
      },
      select: { id: true },
    });
  });

  it('records a missing actor, branch or metadata as null rather than omitting the fields', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'audit-2' });
    const service = new AuditService(prismaWithCreate(create));

    await service.record({
      tenantId: 'tenant-1',
      action: 'tenant.suspended',
      entityType: 'business_tenant',
      entityId: 'tenant-1',
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        tenantId: 'tenant-1',
        actorUserId: null,
        branchId: null,
        action: 'tenant.suspended',
        entityType: 'business_tenant',
        entityId: 'tenant-1',
        metadata: undefined,
      },
      select: { id: true },
    });
  });
});
