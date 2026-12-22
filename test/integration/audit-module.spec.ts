import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Reading the audit trail of one record through the API.
 *
 * The point of the endpoint is that a manager can answer "who changed this price, and when" without a
 * database console, and that the answer stops at the pharmacy's own records.
 */
describe('audit module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let productA: string;
  let productB: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Audit A ${suffix}`, slug: `audit-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Audit B ${suffix}`, slug: `audit-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `audit-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `audit-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantB, userId: memberOfB, status: 'ACTIVE' },
    });

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  it('records a product change and reads it back as history', async () => {
    const created = await request(app.getHttpServer())
      .post('/products')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: `Audit product ${suffix}`, unit: 'box', sellPrice: '10.0000' });
    expect(created.status).toBe(201);
    productA = created.body.data.id;

    const updated = await request(app.getHttpServer())
      .patch(`/products/${productA}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ sellPrice: '12.5000' });
    expect(updated.status).toBe(200);

    const response = await call(`/audit/product/${productA}`);

    expect(response.status).toBe(200);
    const entries = response.body.data as { action: string; metadata: unknown }[];
    expect(entries.map((entry) => entry.action)).toEqual(['product.updated', 'product.created']);
    expect(entries[0].metadata).toEqual({
      changes: { sellPrice: { from: '10.0000', to: '12.5000' } },
    });
  });

  it('honours the limit', async () => {
    const response = await call(`/audit/product/${productA}?limit=1`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('shows nothing for a record this pharmacy never touched', async () => {
    const response = await call(`/audit/product/${randomUUID()}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('shows nothing for another pharmacy record', async () => {
    const foreign = await owner.product.create({
      data: { tenantId: tenantB, name: `Foreign ${suffix}`, unit: 'box', sellPrice: '1.0000' },
    });
    productB = foreign.id;

    await owner.auditLog.create({
      data: {
        tenantId: tenantB,
        action: 'product.created',
        entityType: 'product',
        entityId: productB,
        metadata: { name: 'Foreign' },
      },
    });

    const response = await call(`/audit/product/${productB}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('refuses a malformed entity type and a bad limit', async () => {
    const type = await call(`/audit/Product/${productA}`);
    expect(type.status).toBe(400);

    const limit = await call(`/audit/product/${productA}?limit=0`);
    expect(limit.status).toBe(400);
    expect(limit.body.message).toContain('limit must be a whole number between 1 and 200');
  });
});
