import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { StockService, StockView } from './stock.service';

/** Stock at one branch of the pharmacy the request is scoped to. */
@Controller('branches/:branchId/stock')
@UseGuards(TenantContextGuard)
export class StockController {
  constructor(private readonly stock: StockService) {}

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
}
