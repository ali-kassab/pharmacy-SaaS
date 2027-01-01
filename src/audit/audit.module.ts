import { Module } from '@nestjs/common';
import { TenantModule } from '../tenant/tenant.module';
import { AuditController, BranchActivityController } from './audit.controller';
import { AuditQueryService } from './audit-query.service';
import { AuditService } from './audit.service';

@Module({
  imports: [TenantModule],
  controllers: [AuditController, BranchActivityController],
  providers: [AuditService, AuditQueryService],
  exports: [AuditService],
})
export class AuditModule {}
