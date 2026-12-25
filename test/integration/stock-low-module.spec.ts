import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * What is running low at a branch, through the API: the products at or below a threshold the caller names.
 */
describe('low stock reading (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;
  let brufen: string;
  let augmentin: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Low A ${suffix}`, slug: `low-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Low B ${suffix}`, slug: `low-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `low-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `low-b-${suffix}@example.test`, fullName: 'B' } })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantB, userId: memberOfB, status: 'ACTIVE' },
    });

    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    panadol = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '27.3500' },
      })
    ).id;
    brufen = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Brufen ${suffix}`, unit: 'box', sellPrice: '10.0000' },
      })
    ).id;
    augmentin = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Augmentin ${suffix}`, unit: 'box', sellPrice: '54.0000' },
      })
    ).id;

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(path: string): request.Test {
    const agent = request(app.getHttpServer());
    const asB = path.startsWith('B:');
    const url = path.replace(/^B:/, '');
    return agent
      .get(url)
      .set('x-dev-user-id', asB ? memberOfB : memberOfA)
      .set('x-tenant-id', asB ? tenantB : tenantA);
  }

  async function receive(productId: string, quantity: string): Promise<void> {
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId, quantity });
    expect(response.status).toBe(201);
  }

  it('stocks three products at different levels', async () => {
    await receive(panadol, '2.000');
    await receive(brufen, '5.000');
    await receive(augmentin, '40.000');
  });

  it('lists only what is at or below the threshold, lowest first', async () => {
    const response = await call(`/branches/${branchA}/stock/low?threshold=5`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([
      {
        productId: panadol,
        productName: `Panadol ${suffix}`,
        unit: 'box',
        quantity: '2.000',
        threshold: '5.000',
        shortfall: '3.000',
      },
      {
        productId: brufen,
        productName: `Brufen ${suffix}`,
        unit: 'box',
        quantity: '5.000',
        threshold: '5.000',
        shortfall: '0.000',
      },
    ]);
  });

  it('reads the threshold the caller gives, decimals and all', async () => {
    const none = await call(`/branches/${branchA}/stock/low?threshold=1`);
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual([]);

    const all = await call(`/branches/${branchA}/stock/low?threshold=40.000`);
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(3);
    expect(all.body.data[2]).toMatchObject({ productId: augmentin, quantity: '40.000' });
  });

  it('refuses a reading with no threshold, or one that is not a quantity', async () => {
    const missing = await call(`/branches/${branchA}/stock/low`);
    expect(missing.status).toBe(400);
    expect(missing.body.message).toContain('threshold is required');

    const bad = await call(`/branches/${branchA}/stock/low?threshold=five`);
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('threshold must be a quantity with at most three decimals');
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call(`B:/branches/${branchA}/stock/low?threshold=5`);

    expect(response.status).toBe(404);
  });
});
