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
import { SupplierOverviewView, SupplierView, SuppliersService } from './suppliers.service';

/** Suppliers of the pharmacy the request is scoped to. */
@Controller('suppliers')
@UseGuards(TenantContextGuard)
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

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
  async list(@Req() request: RequestWithTenantContext): Promise<{ data: SupplierView[] }> {
    return { data: await this.suppliers.list(this.context(request).tenantId) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: SupplierView }> {
    this.assertId(id);
    return { data: await this.suppliers.get(this.context(request).tenantId, id) };
  }

  /** The supplier as a buyer sees them: who they are, what is on the way, what they charge now. */
  @Get(':id/overview')
  async overview(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: SupplierOverviewView }> {
    this.assertId(id);
    return { data: await this.suppliers.overview(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: SupplierView }> {
    return { data: await this.suppliers.create(this.context(request), body) };
  }

  @Patch(':id')
  async update(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: SupplierView }> {
    this.assertId(id);
    return { data: await this.suppliers.update(this.context(request), id, body) };
  }
}
