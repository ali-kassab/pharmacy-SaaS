import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { configuration } from './config/configuration';
import { validateEnvironment } from './config/env.validation';
import { AuditModule } from './audit/audit.module';
import { BranchesModule } from './branches/branches.module';
import { CustomersModule } from './customers/customers.module';
import { PriceQuotesModule } from './price-quotes/price-quotes.module';
import { ProductsModule } from './products/products.module';
import { PurchaseCreditNotesModule } from './purchase-credit-notes/purchase-credit-notes.module';
import { PurchaseInvoicesModule } from './purchase-invoices/purchase-invoices.module';
import { PurchaseOrdersModule } from './purchase-orders/purchase-orders.module';
import { ReportsModule } from './reports/reports.module';
import { SalesModule } from './sales/sales.module';
import { ExpensesModule } from './expenses/expenses.module';
import { StaffModule } from './staff/staff.module';
import { StockModule } from './stock/stock.module';
import { SupplierPaymentsModule } from './supplier-payments/supplier-payments.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { TenantModule } from './tenant/tenant.module';
import { CommonModule } from './common/common.module';
import { RequestIdMiddleware } from './common/request-id.middleware';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['.env'],
      validate: validateEnvironment,
      load: [configuration],
    }),
    PrismaModule,
    CommonModule,
    AuditModule,
    TenantModule,
    BranchesModule,
    ProductsModule,
    CustomersModule,
    SuppliersModule,
    SupplierPaymentsModule,
    PurchaseOrdersModule,
    PurchaseInvoicesModule,
    PurchaseCreditNotesModule,
    PriceQuotesModule,
    StockModule,
    StaffModule,
    SalesModule,
    ExpensesModule,
    ReportsModule,
    HealthModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
