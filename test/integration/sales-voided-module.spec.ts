import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * What was voided at a branch, through the API: the voided sales, what they were worth, and who voided them.
 */
describe('voided sales reading (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;
  let keptSale: string;
  let voidedSale: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Voided A ${suffix}`, slug: `voided-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Voided B ${suffix}`, slug: `voided-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `voided-a-${suffix}@example.test`, fullName: 'Mona Hassan' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `voided-b-${suffix}@example.test`, fullName: 'B' } })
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

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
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

  async function post(path: string): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  it('records two sales and voids one of them', async () => {
    const received = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: panadol, quantity: '20.000' });
    expect(received.status).toBe(201);

    const first = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity: '3' }] });
    expect(first.status).toBe(201);
    voidedSale = first.body.data.id;

    const second = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity: '1' }] });
    expect(second.status).toBe(201);
    keptSale = second.body.data.id;

    const voided = await post(`/branches/${branchA}/sales/${voidedSale}/void`);
    expect(voided.status).toBe(200);
  });

  it('lists the voided sale with its money, its lines and who voided it', async () => {
    const response = await call(`/branches/${branchA}/sales/voided`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    const row = response.body.data[0];
    expect(row).toMatchObject({
      id: voidedSale,
      total: '82.05',
      lineCount: 1,
      voidedById: memberOfA,
      voidedByName: 'Mona Hassan',
    });
    expect(new Date(row.voidedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(row.createdAt).getTime(),
    );
  });

  it('leaves the sale that was not voided out of it', async () => {
    const response = await call(`/branches/${branchA}/sales/voided`);

    const ids = response.body.data.map((row: { id: string }) => row.id);
    expect(ids).not.toContain(keptSale);
  });

  it('reads a window, and an empty one returns nothing', async () => {
    const inside = await call(`/branches/${branchA}/sales/voided?from=2020-01-01&to=2030-12-31`);
    expect(inside.status).toBe(200);
    expect(inside.body.data).toHaveLength(1);

    const outside = await call(`/branches/${branchA}/sales/voided?from=2020-01-01&to=2020-12-31`);
    expect(outside.status).toBe(200);
    expect(outside.body.data).toEqual([]);
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call(`B:/branches/${branchA}/sales/voided`);

    expect(response.status).toBe(404);
  });
});
