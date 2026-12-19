import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Integration test: boots the real application against a real PostgreSQL
 * (DATABASE_URL must point at a running instance, see README).
 */
describe('GET /health (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 200 with the application and database reported up', async () => {
    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.app.status).toBe('up');
    expect(response.body.database.status).toBe('up');
    expect(typeof response.body.database.responseTimeMs).toBe('number');
    expect(typeof response.body.timestamp).toBe('string');
  });

  it('reaches PostgreSQL through the Prisma connection', async () => {
    const prisma = app.get(PrismaService);
    const rows = await prisma.$queryRaw<{ result: number }[]>`SELECT 1 AS result`;

    expect(rows[0]?.result).toBe(1);
  });
});
