import { BadRequestException, Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { TenantContext, isUuid } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { AuditActionView, auditActionCatalogue } from './audit-actions';
import { AuditEntryView, AuditQueryService, BranchActivityView } from './audit-query.service';

/** The recorded history of one record, newest first. */
@Controller('audit')
@UseGuards(TenantContextGuard)
export class AuditController {
  constructor(private readonly audit: AuditQueryService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  /** Every action the log can hold, with the words a screen shows for it. */
  @Get('actions')
  actions(): { data: AuditActionView[] } {
    return { data: auditActionCatalogue() };
  }

  @Get(':entityType/:entityId')
  async forEntity(
    @Req() request: RequestWithTenantContext,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: AuditEntryView[] }> {
    return {
      data: await this.audit.forEntity(this.context(request).tenantId, entityType, entityId, query),
    };
  }
}

/** What happened at one branch, newest first, with an optional person or action to narrow it. */
@Controller('branches/:branchId/activity')
@UseGuards(TenantContextGuard)
export class BranchActivityController {
  constructor(private readonly audit: AuditQueryService) {}

  private context(request: RequestWithTenantContext): TenantContext {
    const context = request.tenantContext;
    if (!context) {
      throw new Error('Tenant context missing after the guard');
    }
    return context;
  }

  @Get()
  async forBranch(
    @Req() request: RequestWithTenantContext,
    @Param('branchId') branchId: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: BranchActivityView }> {
    if (!isUuid(branchId)) {
      throw new BadRequestException(['branchId must be a UUID']);
    }
    return { data: await this.audit.forBranch(this.context(request).tenantId, branchId, query) };
  }
}
