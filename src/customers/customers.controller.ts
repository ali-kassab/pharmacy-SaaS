import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { CustomerCreditsView, CustomerView, CustomersService } from './customers.service';

/** Customers of the pharmacy the request is scoped to. */
@Controller('customers')
@UseGuards(TenantContextGuard)
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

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

  @Get()
  async list(@Req() request: RequestWithTenantContext): Promise<{ data: CustomerView[] }> {
    return { data: await this.customers.list(this.context(request).tenantId) };
  }

  @Get(':id/credits')
  async credits(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: CustomerCreditsView }> {
    this.assertId(id);
    return { data: await this.customers.credits(this.context(request).tenantId, id) };
  }

  @Post(':id/credits')
  async addCredit(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: CustomerCreditsView }> {
    this.assertId(id);
    const context = this.context(request);
    return { data: await this.customers.addCredit(context.tenantId, context.userId, id, body) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: CustomerView }> {
    this.assertId(id);
    return { data: await this.customers.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: CustomerView }> {
    return { data: await this.customers.create(this.context(request), body) };
  }

  @Patch(':id')
  async update(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: CustomerView }> {
    this.assertId(id);
    return { data: await this.customers.update(this.context(request), id, body) };
  }
}
