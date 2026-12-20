import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * One audit entry. The caller supplies the tenant and the actor: this service does not
 * decide where tenant context comes from, which is owner decision D1.
 */
export interface AuditEntry {
  tenantId: string;
  action: string;
  entityType: string;
  entityId: string;
  actorUserId?: string | null;
  branchId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Writes append-only audit records (section 9): actor, tenant, branch when applicable,
 * timestamp, action and entity reference.
 *
 * The table is append-only in the database too: the application role holds no UPDATE or
 * DELETE grant on it, so a bug in a service cannot rewrite history.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<{ id: string }> {
    return this.prisma.auditLog.create({
      data: {
        tenantId: entry.tenantId,
        actorUserId: entry.actorUserId ?? null,
        branchId: entry.branchId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        metadata: entry.metadata,
      },
      select: { id: true },
    });
  }
}
