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
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { TenantContext } from '../tenant/tenant-context';
import { BranchView, BranchesService } from './branches.service';

/**
 * Branches of the pharmacy the request is scoped to. Every route runs behind the tenant guard, so
 * the tenant is resolved and authorised before a handler is reached.
 */
@Controller('branches')
@UseGuards(TenantContextGuard)
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      // The guard guarantees this; the check keeps the type honest and fails loudly if it changes.
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async list(@Req() request: RequestWithTenantContext): Promise<{ data: BranchView[] }> {
    return { data: await this.branches.list(this.context(request).tenantId) };
  }

  @Get(':id')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
  ): Promise<{ data: BranchView }> {
    return { data: await this.branches.get(this.context(request).tenantId, id) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: BranchView }> {
    return { data: await this.branches.create(this.context(request), body) };
  }

  @Patch(':id')
  async update(
    @Req() request: RequestWithTenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: BranchView }> {
    return { data: await this.branches.update(this.context(request), id, body) };
  }
}
