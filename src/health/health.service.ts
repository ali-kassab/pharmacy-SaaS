import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type HealthStatus = 'ok' | 'error';
export type ComponentStatus = 'up' | 'down';

export interface HealthReport {
  status: HealthStatus;
  app: {
    status: ComponentStatus;
    uptimeSeconds: number;
  };
  database: {
    status: ComponentStatus;
    responseTimeMs: number;
    error?: string;
  };
  timestamp: string;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(private readonly prisma: PrismaService) {}

  async check(): Promise<HealthReport> {
    const startedAt = Date.now();
    let database: HealthReport['database'];

    try {
      await this.prisma.ping();
      database = { status: 'up', responseTimeMs: Date.now() - startedAt };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown database error';
      this.logger.error(`Database health check failed: ${message}`);
      database = { status: 'down', responseTimeMs: Date.now() - startedAt, error: message };
    }

    return {
      status: database.status === 'up' ? 'ok' : 'error',
      app: { status: 'up', uptimeSeconds: Math.round(process.uptime()) },
      database,
      timestamp: new Date().toISOString(),
    };
  }
}
