import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import {
  parseAuditQuery,
  parseBranchActivityQuery,
  parseEntityId,
  parseEntityType,
} from './audit-query.dto';

export interface AuditEntryView {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  branchId: string | null;
  actorUserId: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}

export interface BranchActivityView {
  branchId: string;
  branchName: string;
  from: Date | null;
  until: Date | null;
  /** How many entries are returned. */
  count: number;
  /** Whether the branch saw more in the window than the page holds. */
  truncated: boolean;
  entries: AuditEntryView[];
}

const ENTRY_FIELDS = {
  id: true,
  action: true,
  entityType: true,
  entityId: true,
  branchId: true,
  actorUserId: true,
  metadata: true,
  createdAt: true,
} as const;

/**
 * Reads the audit log for one record.
 *
 * The table is append-only in the database, so this can only ever return history: there is no write
 * path here, and the application role holds no UPDATE or DELETE grant on it.
 *
 * A record that belongs to another pharmacy returns an empty list rather than a not-found, because the
 * caller names an entity type and id that this pharmacy may simply never have touched, and confirming
 * which ids exist elsewhere would leak.
 */
@Injectable()
export class AuditQueryService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async forEntity(
    tenantId: string,
    rawEntityType: string,
    rawEntityId: string,
    query: unknown,
  ): Promise<AuditEntryView[]> {
    const entityType = parseEntityType(rawEntityType);
    const entityId = parseEntityId(rawEntityId);
    const { limit } = parseAuditQuery(query);

    return this.tenantPrisma.run(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId, entityType, entityId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: ENTRY_FIELDS,
      }),
    );
  }

  /**
   * What happened at one branch, newest first.
   *
   * The audit log records the branch on every entry that has one, so a branch manager can see what was done there
   * without reading record by record or person by person. Two optional filters narrow it to one person or one kind of
   * action, which are the two questions asked next.
   */
  async forBranch(tenantId: string, branchId: string, query: unknown): Promise<BranchActivityView> {
    const { limit, actorUserId, action, from, until } = parseBranchActivityQuery(query);

    return this.tenantPrisma.run(tenantId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { id: branchId, tenantId },
        select: { id: true, name: true },
      });
      if (!branch) {
        throw new NotFoundException('Branch not found');
      }

      const where: Prisma.AuditLogWhereInput = { tenantId, branchId };
      if (actorUserId !== undefined) {
        where.actorUserId = actorUserId;
      }
      if (action !== undefined) {
        where.action = action;
      }
      if (from !== undefined || until !== undefined) {
        where.createdAt = {};
        if (from !== undefined) {
          (where.createdAt as Prisma.DateTimeFilter).gte = from;
        }
        if (until !== undefined) {
          (where.createdAt as Prisma.DateTimeFilter).lt = until;
        }
      }

      const entries = await tx.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit + 1,
        select: ENTRY_FIELDS,
      });
      const truncated = entries.length > limit;

      return {
        branchId: branch.id,
        branchName: branch.name,
        from: from ?? null,
        until: until ?? null,
        count: truncated ? limit : entries.length,
        truncated,
        entries: truncated ? entries.slice(0, limit) : entries,
      };
    });
  }
}
