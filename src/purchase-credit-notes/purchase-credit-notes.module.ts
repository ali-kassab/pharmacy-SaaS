import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TenantModule } from '../tenant/tenant.module';
import { PurchaseCreditNotesController } from './purchase-credit-notes.controller';
import { PurchaseCreditNotesService } from './purchase-credit-notes.service';

@Module({
  imports: [TenantModule, AuditModule],
  controllers: [PurchaseCreditNotesController],
  providers: [PurchaseCreditNotesService],
})
export class PurchaseCreditNotesModule {}
