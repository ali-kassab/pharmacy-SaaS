import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';

/**
 * The first tenant-scoped read path. It exists to prove the context path end to end: the guard
 * resolves and authorises the tenant, the query runs inside a transaction with the tenant set, and
 * Row-Level Security plus an explicit tenant filter both restrict the result.
 */
@Controller('branches')
@UseGuards(TenantContextGuard)
export class BranchesController {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  @Get()
  async list(@Req() request: RequestWithTenantContext): Promise<{
    data: { id: string; name: string; code: string; status: string }[];
  }> {
    const tenantId = request.tenantContext?.tenantId;
    if (!tenantId) {
      // The guard guarantees this; the check keeps the type honest and fails loudly if it changes.
      throw new Error('Tenant context missing after the guard');
    }

    const branches = await this.tenantPrisma.run(tenantId, (tx) =>
      tx.branch.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, code: true, status: true },
      }),
    );

    return { data: branches };
  }
}
