import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { parseAuditQuery, parseEntityId, parseEntityType } from './audit-query.dto';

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
}
