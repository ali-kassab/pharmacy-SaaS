import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { ExpenseList, ExpenseView, ExpensesService } from './expenses.service';

/** Money the pharmacy paid out, at one branch. */
@Controller('branches/:branchId/expenses')
@UseGuards(TenantContextGuard)
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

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
  ): Promise<{ data: ExpenseList }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    return { data: await this.expenses.list(this.context(request).tenantId, branchId, query) };
  }

  @Post()
  async create(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: ExpenseView }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    const context = this.context(request);
    return {
      data: await this.expenses.create(context.tenantId, context.userId, branchId, body),
    };
  }
}
