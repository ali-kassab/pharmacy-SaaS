import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Runs work with the tenant set on the database session, inside one transaction.
 *
 * Condition 4 of the owner's D1 decision, and the reason this class exists at all: the tenant is
 * set with set_config(..., true), which is transaction-local, inside the same transaction that
 * runs the queries. Prisma reuses pooled connections across requests, so a connection-level SET
 * would survive into the next request that borrows the connection and hand one pharmacy another
 * pharmacy's rows with no error anywhere. There is deliberately no connection-level path here.
 */
@Injectable()
export class TenantPrismaService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return work(tx);
    });
  }

  /**
   * Condition 3: an ACTIVE membership of this user in this tenant, checked inside a transaction
   * scoped to that same tenant, so the check cannot read across tenants either.
   */
  async hasActiveMembership(tenantId: string, userId: string): Promise<boolean> {
    return this.run(tenantId, async (tx) => {
      const membership = await tx.membership.findFirst({
        where: { tenantId, userId, status: 'ACTIVE' },
        select: { id: true },
      });
      return membership !== null;
    });
  }
}
