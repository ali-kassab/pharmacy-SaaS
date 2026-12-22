import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { TenantContext } from '../tenant/tenant-context';
import { RequestWithTenantContext, TenantContextGuard } from '../tenant/tenant-context.guard';
import { AuditEntryView, AuditQueryService } from './audit-query.service';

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
