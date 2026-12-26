import { BadRequestException, Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { CustomerHistoryView, CustomerSaleView, SalesService } from './sales.service';

/**
 * One customer's purchases, which is what a CRM screen shows.
 *
 * The route lives in the sales module rather than the customers module because the query is over the
 * sale table and belongs with the rest of the sales readings.
 */
@Controller('customers/:customerId/sales')
@UseGuards(TenantContextGuard)
export class CustomerSalesController {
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
    @Param('customerId') customerId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: CustomerSaleView[] }> {
    if (!isUuid(customerId)) {
      throw new BadRequestException(['customerId must be a UUID']);
    }
    return {
      data: await this.sales.byCustomer(this.context(request).tenantId, customerId, query),
    };
  }

  /** What this customer has bought over a window, added up. */
  @Get('history')
  async history(
    @Req() request: RequestWithTenantContext,
    @Param('customerId') customerId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: CustomerHistoryView }> {
    if (!isUuid(customerId)) {
      throw new BadRequestException(['customerId must be a UUID']);
    }
    return {
      data: await this.sales.customerHistory(this.context(request).tenantId, customerId, query),
    };
  }
}
