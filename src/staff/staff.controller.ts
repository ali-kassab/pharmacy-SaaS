import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { MemberActivityView, MemberView, StaffService, StaffView } from './staff.service';

/** Who works at one branch of the pharmacy the request is scoped to. */
@Controller('branches/:branchId/staff')
@UseGuards(TenantContextGuard)
export class StaffController {
  constructor(private readonly staff: StaffService) {}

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
  ): Promise<{ data: StaffView[] }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    return { data: await this.staff.list(this.context(request).tenantId, branchId, query) };
  }

  /** Puts a member of the pharmacy on this branch. Assigning the same person again changes nothing. */
  @Post()
  async assign(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
  ): Promise<{ data: StaffView }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    return { data: await this.staff.assign(this.context(request), branchId, body) };
  }

  /**
   * Ends a person's work at this branch. The assignment is closed rather than erased, so the record of who worked
   * here survives and the response says when it ended.
   */
  @Delete(':userId')
  async end(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Param('userId') userId: string,
  ): Promise<{ data: StaffView }> {
    if (!isUuid(branchId) || !isUuid(userId)) {
      throw new BadRequestException(['branchId and userId must be UUIDs']);
    }
    return { data: await this.staff.end(this.context(request), branchId, userId) };
  }
}

/** One member of the pharmacy, whichever branch they work at. */
@Controller('members')
@UseGuards(TenantContextGuard)
export class MembersController {
  constructor(private readonly staff: StaffService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get(':userId')
  async get(
    @Req() request: RequestWithTenantContext,
    @Param('userId') userId: string,
  ): Promise<{ data: MemberView }> {
    if (!isUuid(userId)) {
      throw new BadRequestException(['userId must be a UUID']);
    }
    return { data: await this.staff.member(this.context(request).tenantId, userId) };
  }

  /** What this member did, newest first: the activity history the audit log already holds. */
  @Get(':userId/activity')
  async activity(
    @Req() request: RequestWithTenantContext,
    @Param('userId') userId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: MemberActivityView }> {
    if (!isUuid(userId)) {
      throw new BadRequestException(['userId must be a UUID']);
    }
    return { data: await this.staff.activity(this.context(request).tenantId, userId, query) };
  }
}
