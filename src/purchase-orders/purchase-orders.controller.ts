import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import {
  OpenOrdersView,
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

  /** What the branch still has on the way, grouped by supplier. Declared before :id so it is not read as one. */
  @Get('open')
  async open(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
  ): Promise<{ data: OpenOrdersView }> {
    this.assertBranchId(branchId);
    return { data: await this.purchaseOrders.open(this.context(request).tenantId, branchId) };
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

  /** Sends a draft to the supplier. Only a draft moves, and the order is never deleted. */
  /** Rewrites a draft's lines. The body carries the whole new set; a missing line is a removed one. */
  @Put(':id/lines')
  async replaceLines(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: PurchaseOrderView }> {
    this.assertBranchId(branchId);
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.purchaseOrders.replaceLines(
        context.tenantId,
        context.userId,
        branchId,
        id,
        body,
      ),
    };
  }

  @Post(':id/send')
  @HttpCode(200)
  async send(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: PurchaseOrderView }> {
    this.assertBranchId(branchId);
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.purchaseOrders.send(context.tenantId, context.userId, branchId, id),
    };
  }

  /** Cancels a draft. A sent order is corrected by a reversing record, not cancelled here. */
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('id') id: string,
  ): Promise<{ data: PurchaseOrderView }> {
    this.assertBranchId(branchId);
    if (!isUuid(id)) {
      throw new BadRequestException(['id must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.purchaseOrders.cancel(context.tenantId, context.userId, branchId, id),
    };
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
