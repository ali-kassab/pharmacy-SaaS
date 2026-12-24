import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TenantModule } from '../tenant/tenant.module';
import { PriceQuotesController } from './price-quotes.controller';
import { PriceQuotesService } from './price-quotes.service';

@Module({
  imports: [TenantModule, AuditModule],
  controllers: [PriceQuotesController],
  providers: [PriceQuotesService],
})
export class PriceQuotesModule {}
