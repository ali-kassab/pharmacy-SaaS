import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import {
  DailySalesView,
  ProductSalesView,
  SaleReturnView,
  SaleSummaryView,
  SaleView,
  SalesService,
  SalesSummaryView,
  VoidedSaleView,
} from './sales.service';

/** Sales at one branch of the pharmacy the request is scoped to. */
@Controller('branches/:branchId/sales')
@UseGuards(TenantContextGuard)
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SaleSummaryView[] }> {
    return { data: await this.sales.list(this.context(request).tenantId, branchId, query) };
  }

  @Get('summary')
  async summary(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SalesSummaryView }> {
    return { data: await this.sales.summary(this.context(request).tenantId, branchId, query) };
  }

  @Get('by-product')
  async byProduct(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: ProductSalesView[] }> {
    return { data: await this.sales.byProduct(this.context(request).tenantId, branchId, query) };
  }

  @Get('by-day')
  async byDay(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: DailySalesView[] }> {
    return { data: await this.sales.byDay(this.context(request).tenantId, branchId, query) };
  }

  /** What was voided at this branch, newest first, with who voided it and when. */
  @Get('voided')
  async voided(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: VoidedSaleView[] }> {
    return { data: await this.sales.voided(this.context(request).tenantId, branchId, query) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: SaleView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return { data: await this.sales.get(this.context(request).tenantId, branchId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: SaleView }> {
    const context = this.context(request);
    return { data: await this.sales.create(context.tenantId, context.userId, branchId, body) };
  }

  /** Void a completed sale: the stock returns to the shelf and the sale stops counting as revenue. */
  @Post(':id/payments')
  @HttpCode(200)
  async recordPayments(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: SaleView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.sales.recordPayments(context.tenantId, context.userId, branchId, id, body),
    };
  }

  @Post(':id/returns')
  async createReturn(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: SaleReturnView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.sales.createReturn(context.tenantId, context.userId, branchId, id, body),
    };
  }

  @Post(':id/void')
  @HttpCode(200)
  async void(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: SaleView }> {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return { data: await this.sales.void(context.tenantId, context.userId, branchId, id) };
  }
}
