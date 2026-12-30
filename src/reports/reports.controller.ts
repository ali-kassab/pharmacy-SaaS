import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import {
  BranchPerformanceView,
  CashCountView,
  ProfitView,
  CashierPerformanceView,
  DailyReportView,
  DayCloseView,
  PurchaseRegisterView,
  ReportsService,
  SoldProductView,
  SupplierPayablesView,
  SupplierStatementView,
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

  /** One supplier's account in date order, with a running balance. */
  @Get('suppliers/:id/statement')
  async supplierStatement(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SupplierStatementView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return {
      data: await this.reports.supplierStatement(this.context(request).tenantId, id, query),
    };
  }

  /** What sold in a window, one row per product, largest first. */
  @Get('sales-products')
  async soldProducts(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SoldProductView[] }> {
    return { data: await this.reports.soldProducts(this.context(request).tenantId, query) };
  }

  /** Who took what in a window, largest first. */
  @Get('cashiers')
  async cashiers(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: CashierPerformanceView[] }> {
    return { data: await this.reports.cashiers(this.context(request).tenantId, query) };
  }

  /** What the branch made in a window: takings, less the cost of the goods, less what it paid out. */
  @Get('branches/:id/profit')
  async profit(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: ProfitView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return { data: await this.reports.profit(this.context(request).tenantId, id, query) };
  }

  /** Records what the person closing the till counted, against what the day says should be there. */
  @Post('branches/:id/cash-counts')
  async recordCashCount(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: CashCountView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.reports.recordCashCount(context.tenantId, context.userId, id, body),
    };
  }

  /** One branch's day, gathered for the moment the till is counted. */
  @Get('branches/:id/day-close')
  async dayClose(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: DayCloseView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return { data: await this.reports.dayClose(this.context(request).tenantId, id, query) };
  }
}
