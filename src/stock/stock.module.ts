import { Module } from '@nestjs/common';
import { TenantModule } from '../tenant/tenant.module';
import { StockController } from './stock.controller';
import { StockService } from './stock.service';
import { StockTakesService } from './stock-takes.service';

@Module({
  imports: [TenantModule],
  controllers: [StockController],
  providers: [StockService, StockTakesService],
})
export class StockModule {}
