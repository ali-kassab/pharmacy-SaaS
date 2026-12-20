import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../src/audit/audit.service';
import { BranchesService } from '../../src/branches/branches.service';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const CONTEXT = { tenantId: 'tenant-1', userId: 'user-1' };

function serviceWith(
  tx: Record<string, unknown>,
  auditRecord: jest.Mock = jest.fn().mockResolvedValue({ id: 'audit-1' }),
): BranchesService {
  const tenantPrisma = {
    run: jest.fn((_tenantId: string, work: (client: unknown) => unknown) => work(tx)),
  } as unknown as TenantPrismaService;
  const audit = { record: auditRecord } as unknown as AuditService;
  return new BranchesService(tenantPrisma, audit);
}

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

describe('BranchesService', () => {
  it('creates the branch and its audit record in the same transaction', async () => {
    const created = { id: 'branch-1', name: 'Main', code: 'MAIN', status: 'ACTIVE' };
    const tx = { branch: { create: jest.fn().mockResolvedValue(created) } };
    const auditRecord = jest.fn().mockResolvedValue({ id: 'audit-1' });
    const service = serviceWith(tx, auditRecord);

    const result = await service.create(CONTEXT, { name: 'Main', code: 'main' });

    expect(result).toEqual(created);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: CONTEXT.tenantId,
        actorUserId: CONTEXT.userId,
        action: 'branch.created',
        entityType: 'branch',
        entityId: 'branch-1',
      }),
      tx,
    );
  });

  it('turns a duplicate code into a conflict rather than a server error', async () => {
    const tx = { branch: { create: jest.fn().mockRejectedValue(uniqueViolation()) } };
    const service = serviceWith(tx);

    await expect(service.create(CONTEXT, { name: 'Main', code: 'MAIN' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('reports a branch of another tenant as not found', async () => {
    const tx = { branch: { findFirst: jest.fn().mockResolvedValue(null) } };
    const service = serviceWith(tx);

    await expect(service.get(CONTEXT.tenantId, 'other-tenant-branch')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('scopes the list query to the tenant', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = serviceWith({ branch: { findMany } });

    await service.list(CONTEXT.tenantId);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: CONTEXT.tenantId } }),
    );
  });

  it('updates a branch and records what changed', async () => {
    const existing = { id: 'branch-1', name: 'Main', code: 'MAIN', status: 'ACTIVE' };
    const updated = { ...existing, name: 'Renamed' };
    const tx = {
      branch: {
        findFirst: jest.fn().mockResolvedValue(existing),
        update: jest.fn().mockResolvedValue(updated),
      },
    };
    const auditRecord = jest.fn().mockResolvedValue({ id: 'audit-2' });
    const service = serviceWith(tx, auditRecord);

    const result = await service.update(CONTEXT, 'branch-1', { name: 'Renamed' });

    expect(result).toEqual(updated);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'branch.updated',
        entityId: 'branch-1',
        metadata: { changes: { name: { from: 'Main', to: 'Renamed' } } },
      }),
      tx,
    );
  });

  it('refuses to update a branch of another tenant', async () => {
    const tx = { branch: { findFirst: jest.fn().mockResolvedValue(null) } };
    const service = serviceWith(tx);

    await expect(service.update(CONTEXT, 'other-branch', { name: 'X' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('turns a duplicate code on update into a conflict', async () => {
    const tx = {
      branch: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'branch-1', name: 'Main', code: 'MAIN', status: 'ACTIVE' }),
        update: jest.fn().mockRejectedValue(uniqueViolation()),
      },
    };
    const service = serviceWith(tx);

    await expect(service.update(CONTEXT, 'branch-1', { code: 'OTHER' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
