import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import {
  BranchPerformanceView,
  DailyReportView,
  PurchaseRegisterView,
  ReportsService,
  SupplierPayablesView,
} from './reports.service';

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

  @Get('days')
  async dailySales(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: DailyReportView[] }> {
    return { data: await this.reports.dailySales(this.context(request).tenantId, query) };
  }

  @Get('branches')
  async branchPerformance(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: BranchPerformanceView[] }> {
    return { data: await this.reports.branchPerformance(this.context(request).tenantId, query) };
  }

  /** What the pharmacy owes each supplier, most owed first. */
  @Get('payables')
  async payables(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SupplierPayablesView[] }> {
    return { data: await this.reports.payables(this.context(request).tenantId, query) };
  }
  /** What was bought in a window, one row per supplier and product, largest first. */
  @Get('purchases')
  async purchases(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: PurchaseRegisterView[] }> {
    return { data: await this.reports.purchases(this.context(request).tenantId, query) };
  }
}
