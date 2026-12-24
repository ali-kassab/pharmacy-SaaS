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
  PurchaseInvoiceSummaryView,
  PurchaseInvoiceView,
  PurchaseInvoicesService,
} from './purchase-invoices.service';

/** The supplier invoices of the pharmacy the request is scoped to. */
@Controller('purchase-invoices')
@UseGuards(TenantContextGuard)
export class PurchaseInvoicesController {
  constructor(private readonly invoices: PurchaseInvoicesService) {}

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

  /** Newest invoice date first, with an optional supplier and a Cairo-day window. */
  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: PurchaseInvoiceSummaryView[] }> {
    return { data: await this.invoices.list(this.context(request).tenantId, query) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: PurchaseInvoiceView }> {
    this.assertId(id);
    return { data: await this.invoices.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: PurchaseInvoiceView }> {
    const context = this.context(request);
    return { data: await this.invoices.create(context.tenantId, context.userId, body) };
  }
}
