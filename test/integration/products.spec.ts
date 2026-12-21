import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/** The products module end to end, through the real guard, RLS and database. */
describe('products module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Products mod A ${suffix}`, slug: `products-mod-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Products mod B ${suffix}`, slug: `products-mod-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `products-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `products-b-${suffix}@example.test`, fullName: 'B' },
      })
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
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function asA() {
    return request(app.getHttpServer())
      .get('/products')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  it('creates a product with a four-decimal price', async () => {
    const response = await request(app.getHttpServer())
      .post('/products')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        name: `Panadol ${suffix}`,
        unit: 'box',
        sellPrice: '27.35',
        barcode: `6221${suffix}`,
      });

    expect(response.status).toBe(201);
    expect(response.body.data.sellPrice).toBe('27.3500');
    expect(response.body.data.isActive).toBe(true);
  });

  it('lists it and reads it by id', async () => {
    const list = await asA();
    expect(list.status).toBe(200);
    const id = list.body.data[0].id;

    const one = await request(app.getHttpServer())
      .get(`/products/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(one.status).toBe(200);
    expect(one.body.data.id).toBe(id);
  });

  it('audits the creation', async () => {
    const rows = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'product.created' },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].actorUserId).toBe(memberOfA);
  });

  it('refuses a duplicate name with a conflict', async () => {
    const response = await request(app.getHttpServer())
      .post('/products')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: `Panadol ${suffix}`, unit: 'box', sellPrice: '10' });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already exists/i);
  });

  it('refuses a price with five decimals', async () => {
    const response = await request(app.getHttpServer())
      .post('/products')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: `Bad price ${suffix}`, unit: 'box', sellPrice: '1.00001' });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain(
      'sellPrice must be a positive amount with at most four decimal places',
    );
  });

  it('changes the price and audits the before and after', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/products/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ sellPrice: '29.99' });

    expect(response.status).toBe(200);
    expect(response.body.data.sellPrice).toBe('29.9900');

    const audit = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'product.updated' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      changes: { sellPrice: { from: '27.3500', to: '29.9900' } },
    });
  });

  it('deactivates a product instead of deleting it', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/products/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ isActive: false });

    expect(response.status).toBe(200);
    expect(response.body.data.isActive).toBe(false);
  });

  it('reports another tenant product as not found', async () => {
    const list = await asA();
    const productOfA = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .get(`/products/${productOfA}`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(404);
  });

  it('keeps each tenant list to its own products', async () => {
    const response = await request(app.getHttpServer())
      .get('/products')
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
  });
});
