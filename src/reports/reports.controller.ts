import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { BranchPerformanceView, ReportsService } from './reports.service';

/** Readings over the pharmacy's own records. */
@Controller('reports')
@UseGuards(TenantContextGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get('branches')
  async branchPerformance(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: BranchPerformanceView[] }> {
    return { data: await this.reports.branchPerformance(this.context(request).tenantId, query) };
  }
}
