import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TenantModule } from '../tenant/tenant.module';
import { MemberRolesController, RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({
  imports: [TenantModule, AuditModule],
  controllers: [StaffController, RolesController, MemberRolesController],
  providers: [StaffService, RolesService],
})
export class StaffModule {}
