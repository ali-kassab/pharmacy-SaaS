import {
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
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { ProductView, ProductsService } from './products.service';

/** Products of the pharmacy the request is scoped to. */
@Controller('products')
@UseGuards(TenantContextGuard)
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async list(@Req() request: RequestWithTenantContext): Promise<{ data: ProductView[] }> {
    return { data: await this.products.list(this.context(request).tenantId) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: ProductView }> {
    return { data: await this.products.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: ProductView }> {
    return { data: await this.products.create(this.context(request), body) };
  }

  @Patch(':id')
  async update(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: ProductView }> {
    return { data: await this.products.update(this.context(request), id, body) };
  }
}
