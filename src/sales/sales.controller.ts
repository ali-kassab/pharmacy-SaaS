import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { SaleView, SalesService } from './sales.service';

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
}
