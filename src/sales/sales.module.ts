import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TenantModule } from '../tenant/tenant.module';
import { CustomerSalesController } from './customer-sales.controller';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [TenantModule, AuditModule],
  controllers: [SalesController, CustomerSalesController],
  providers: [SalesService],
})
export class SalesModule {}
