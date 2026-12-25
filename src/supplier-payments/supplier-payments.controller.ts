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
  SupplierPaymentAllocationView,
  SupplierPaymentView,
  SupplierPaymentsService,
} from './supplier-payments.service';

/** Money paid to the pharmacy's suppliers. */
@Controller('supplier-payments')
@UseGuards(TenantContextGuard)
export class SupplierPaymentsController {
  constructor(private readonly payments: SupplierPaymentsService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  private assertId(id: string): void {
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
  }

  /** Newest paid day first, with an optional supplier and a Cairo-day window. */
  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: SupplierPaymentView[] }> {
    return { data: await this.payments.list(this.context(request).tenantId, query) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: SupplierPaymentView }> {
    this.assertId(id);
    return { data: await this.payments.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: SupplierPaymentView }> {
    const context = this.context(request);
    return { data: await this.payments.create(context.tenantId, context.userId, body) };
  }

  /** The invoices this payment settled. */
  @Get(':id/allocations')
  async allocations(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: SupplierPaymentAllocationView[] }> {
    this.assertId(id);
    return { data: await this.payments.listAllocations(this.context(request).tenantId, id) };
  }

  /** Settle an invoice with a payment that has not been allocated yet, or not fully. */
  @Post(':id/allocations')
  @HttpCode(201)
  async allocate(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: SupplierPaymentAllocationView }> {
    this.assertId(id);
    const context = this.context(request);
    return { data: await this.payments.allocate(context.tenantId, context.userId, id, body) };
  }
}
