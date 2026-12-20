import { Injectable, Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TenantContextGuard } from './tenant-context.guard';
import { TenantPrismaService } from './tenant-prisma.service';

/**
 * Owner decision D1, Shape A: tenant context comes from a development identity header until real
 * authentication exists, and this build refuses to start in production rather than pretend.
 */
@Injectable()
export class TenantStartupCheck implements OnModuleInit {
  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    if (this.config.get<boolean>('isProduction')) {
      throw new Error(
        'Refusing to start: tenant context is resolved from development headers and real authentication is not implemented yet (owner decision D1, Shape A). This build must not run in production.',
      );
    }
  }
}

@Module({
  providers: [TenantPrismaService, TenantContextGuard, TenantStartupCheck],
  exports: [TenantPrismaService, TenantContextGuard],
})
export class TenantModule {}
