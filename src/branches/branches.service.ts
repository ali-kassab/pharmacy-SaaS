import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../tenant/tenant-context';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseCreateBranch, parseUpdateBranch } from './branches.dto';

export interface BranchView {
  id: string;
  name: string;
  code: string;
  status: string;
  createdAt: Date;
}

const BRANCH_FIELDS = {
  id: true,
  name: true,
  code: true,
  status: true,
  createdAt: true,
} as const;

@Injectable()
export class BranchesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  list(tenantId: string): Promise<BranchView[]> {
    return this.tenantPrisma.run(tenantId, (tx) =>
      tx.branch.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        select: BRANCH_FIELDS,
      }),
    );
  }

  async get(tenantId: string, branchId: string): Promise<BranchView> {
    const branch = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.branch.findFirst({ where: { id: branchId, tenantId }, select: BRANCH_FIELDS }),
    );

    if (!branch) {
      // A branch of another tenant is indistinguishable from one that does not exist, which is
      // deliberate: a 403 here would confirm that an id belongs to somebody else.
      throw new NotFoundException('Branch not found');
    }

    return branch;
  }

  async create(context: TenantContext, body: unknown): Promise<BranchView> {
    const input = parseCreateBranch(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      let branch: BranchView;
      try {
        branch = await tx.branch.create({
          data: { tenantId: context.tenantId, name: input.name, code: input.code },
          select: BRANCH_FIELDS,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(`A branch with code ${input.code} already exists`);
        }
        throw error;
      }

      // Same transaction: the branch and the record of who created it land together or not at all.
      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          branchId: branch.id,
          action: 'branch.created',
          entityType: 'branch',
          entityId: branch.id,
          metadata: { name: branch.name, code: branch.code },
        },
        tx,
      );

      return branch;
    });
  }

  /**
   * A partial update. The audit record carries the fields that changed, before and after, so a
   * later reader can see what happened without reconstructing it from two versions of the row.
   */
  async update(context: TenantContext, branchId: string, body: unknown): Promise<BranchView> {
    const input = parseUpdateBranch(body);

    return this.tenantPrisma.run(context.tenantId, async (tx) => {
      const existing = await tx.branch.findFirst({
        where: { id: branchId, tenantId: context.tenantId },
        select: BRANCH_FIELDS,
      });

      if (!existing) {
        throw new NotFoundException('Branch not found');
      }

      let updated: BranchView;
      try {
        updated = await tx.branch.update({
          where: { id: branchId },
          data: {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.code === undefined ? {} : { code: input.code }),
            ...(input.status === undefined ? {} : { status: input.status }),
          },
          select: BRANCH_FIELDS,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException(`A branch with code ${input.code} already exists`);
        }
        throw error;
      }

      const changes: Record<string, { from: string; to: string }> = {};
      for (const field of ['name', 'code', 'status'] as const) {
        if (existing[field] !== updated[field]) {
          changes[field] = { from: existing[field], to: updated[field] };
        }
      }

      await this.audit.record(
        {
          tenantId: context.tenantId,
          actorUserId: context.userId,
          branchId: updated.id,
          action: 'branch.updated',
          entityType: 'branch',
          entityId: updated.id,
          metadata: { changes },
        },
        tx,
      );

      return updated;
    });
  }
}
