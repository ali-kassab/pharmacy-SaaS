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
  PurchaseOrderSummaryView,
  PurchaseOrderView,
  PurchaseOrdersService,
} from './purchase-orders.service';

/** Purchase orders of one branch of the pharmacy the request is scoped to. */
@Controller('branches/:branchId/purchase-orders')
@UseGuards(TenantContextGuard)
export class PurchaseOrdersController {
  constructor(private readonly purchaseOrders: PurchaseOrdersService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  private assertBranchId(branchId: string): void {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
  }

  @Get()
  async list(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: PurchaseOrderSummaryView[] }> {
    this.assertBranchId(branchId);
    return {
      data: await this.purchaseOrders.list(this.context(request).tenantId, branchId, query),
    };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: PurchaseOrderView }> {
    this.assertBranchId(branchId);
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    return { data: await this.purchaseOrders.get(this.context(request).tenantId, branchId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: PurchaseOrderView }> {
    this.assertBranchId(branchId);
    const context = this.context(request);
    return {
      data: await this.purchaseOrders.create(context.tenantId, context.userId, branchId, body),
    };
  }
}
