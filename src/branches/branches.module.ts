import { Module } from '@nestjs/common';
import { TenantModule } from '../tenant/tenant.module';
import { BranchesController } from './branches.controller';

@Module({
  imports: [TenantModule],
  controllers: [BranchesController],
})
export class BranchesModule {}
