import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { OpenOrdersAcrossBranchesView, PurchaseOrdersService } from './purchase-orders.service';

/**
 * Purchasing across the whole pharmacy, for a buyer who works for the business rather than for one
 * counter. The branch-scoped readings live on the branch's own controller.
 */
@Controller('purchase-orders')
@UseGuards(TenantContextGuard)
export class PurchaseOrdersOverviewController {
  constructor(private readonly purchaseOrders: PurchaseOrdersService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  /** Everything the pharmacy still has on the way, by supplier and by branch. */
  @Get('open')
  async open(
    @Req() request: RequestWithTenantContext,
  ): Promise<{ data: OpenOrdersAcrossBranchesView }> {
    return { data: await this.purchaseOrders.openAll(this.context(request).tenantId) };
  }
}
