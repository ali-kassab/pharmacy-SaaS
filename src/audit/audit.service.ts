import { Prisma, PrismaClient } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditAction } from './audit-actions';

/**
 * One audit entry. The caller supplies the tenant and the actor: this service does not
 * decide where tenant context comes from, which is owner decision D1.
 */
export interface AuditEntry {
  tenantId: string;
  /** One of the actions in `audit-actions.ts`; a name outside that list does not compile. */
  action: AuditAction;
  entityType: string;
  entityId: string;
  actorUserId?: string | null;
  branchId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

type AuditClient = Pick<PrismaClient, 'auditLog'> | Prisma.TransactionClient;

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

  /**
   * Pass the transaction the business change is running in, so the change and its audit record
   * commit together or not at all. Omitting it writes on the service connection.
   */
  async record(entry: AuditEntry, client?: AuditClient): Promise<{ id: string }> {
    const target = client ?? this.prisma;

    return target.auditLog.create({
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
