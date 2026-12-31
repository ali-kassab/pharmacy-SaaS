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
  BatchView,
  LowStockView,
  MovementView,
  StockLedgerView,
  StockReconciliationView,
  StockService,
  StockView,
} from './stock.service';
import { StockTakeView, StockTakesService } from './stock-takes.service';

/** Stock at one branch of the pharmacy the request is scoped to. */
@Controller('branches/:branchId/stock')
@UseGuards(TenantContextGuard)
export class StockController {
  constructor(
    private readonly stock: StockService,
    private readonly stockTakes: StockTakesService,
  ) {}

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
  ): Promise<{ data: StockView[] }> {
    return { data: await this.stock.list(this.context(request).tenantId, branchId) };
  }

  @Get('batches')
  async batches(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: BatchView[] }> {
    return { data: await this.stock.batches(this.context(request).tenantId, branchId, query) };
  }

  @Get('movements')
  async movements(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: MovementView[] }> {
    return { data: await this.stock.movements(this.context(request).tenantId, branchId, query) };
  }

  /** One product's ledger: why the shelf holds what it holds. */

  /** What is running low at this branch, against a threshold the caller names. */
  @Get('low')
  async lowStock(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: LowStockView[] }> {
    return { data: await this.stock.lowStock(this.context(request).tenantId, branchId, query) };
  }

  @Get('ledger')
  async ledger(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: StockLedgerView }> {
    return { data: await this.stock.ledger(this.context(request).tenantId, branchId, query) };
  }

  /** Where the shelf and its batches disagree at this branch: the reading a pharmacist works from before counting. */
  @Get('reconciliation')
  async reconciliation(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: StockReconciliationView }> {
    return {
      data: await this.stock.reconciliation(this.context(request).tenantId, branchId, query),
    };
  }

  @Post('receive')
  @HttpCode(201)
  async receive(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: StockView }> {
    return { data: await this.stock.receive(this.context(request).tenantId, branchId, body) };
  }

  @Post('transfer')
  @HttpCode(200)
  async transfer(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: StockView }> {
    return { data: await this.stock.transfer(this.context(request).tenantId, branchId, body) };
  }

  @Post('adjust')
  @HttpCode(200)
  async adjust(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: StockView }> {
    return { data: await this.stock.adjust(this.context(request).tenantId, branchId, body) };
  }

  /** Counts the shelf: what a person counted against what the books say, and the difference applied. */
  @Post('takes')
  async createTake(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: StockTakeView }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    const context = this.context(request);
    return { data: await this.stockTakes.create(context.tenantId, context.userId, branchId, body) };
  }

  @Get('takes/:id')
  async getTake(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: StockTakeView }> {
    if (!isUuid(branchId) || !isUuid(id)) {
      throw new BadRequestException(['branchId and id must be UUIDs']);
    }
    return { data: await this.stockTakes.get(this.context(request).tenantId, branchId, id) };
  }
}
