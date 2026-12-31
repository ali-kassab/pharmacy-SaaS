import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { MemberRolesView, RoleView, RolesService } from './roles.service';

/** The pharmacy's roles: its own names for the jobs its staff do. */
@Controller('roles')
@UseGuards(TenantContextGuard)
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async list(@Req() request: RequestWithTenantContext): Promise<{ data: RoleView[] }> {
    return { data: await this.roles.list(this.context(request).tenantId) };
  }

  /** A new role. Two roles with one name in one pharmacy are refused, because they would make a person's roles ambiguous. */
  @Post()
  async create(
    @Req() request: RequestWithTenantContext,
    @Body() body: unknown,
  ): Promise<{ data: RoleView }> {
    return { data: await this.roles.create(this.context(request), body) };
  }
}

/** The roles one member of the pharmacy holds. */
@Controller('members/:userId/roles')
@UseGuards(TenantContextGuard)
export class MemberRolesController {
  constructor(private readonly roles: RolesService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  /** Gives the member a role. Giving the same role again changes nothing. */
  @Post()
  async grant(
    @Req() request: RequestWithTenantContext,
    @Param('userId') userId: string,
    @Body() body: unknown,
  ): Promise<{ data: MemberRolesView }> {
    if (!isUuid(userId)) {
      throw new BadRequestException(['userId must be a UUID']);
    }
    return { data: await this.roles.grant(this.context(request), userId, body) };
  }

  @Delete(':roleId')
  async revoke(
    @Req() request: RequestWithTenantContext,
    @Param('userId') userId: string,
    @Param('roleId') roleId: string,
  ): Promise<{ data: MemberRolesView }> {
    if (!isUuid(userId) || !isUuid(roleId)) {
      throw new BadRequestException(['userId and roleId must be UUIDs']);
    }
    return { data: await this.roles.revoke(this.context(request), userId, roleId) };
  }
}
