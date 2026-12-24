import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TenantModule } from '../tenant/tenant.module';
import { PurchaseOrdersOverviewController } from './purchase-orders-overview.controller';
import { PurchaseOrdersController } from './purchase-orders.controller';
import { PurchaseOrdersService } from './purchase-orders.service';

@Module({
  imports: [TenantModule, AuditModule],
  controllers: [PurchaseOrdersController, PurchaseOrdersOverviewController],
  providers: [PurchaseOrdersService],
})
export class PurchaseOrdersModule {}
