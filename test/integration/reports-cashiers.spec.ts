import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Who took what in a window, through the API: the takings per user who recorded a sale.
 */
describe('cashier takings report (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let second: string;
  let branchA: string;
  let panadol: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Cashier A ${suffix}`, slug: `cashier-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Cashier B ${suffix}`, slug: `cashier-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `cashier-a-${suffix}@example.test`, fullName: 'Mona Hassan' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `cashier-b-${suffix}@example.test`, fullName: 'Other Pharmacy' },
      })
    ).id;
    second = (
      await owner.user.create({
        data: { email: `cashier-c-${suffix}@example.test`, fullName: 'Omar Ali' },
      })
    ).id;

    await owner.membership.create({
      data: { tenantId: tenantA, userId: memberOfA, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantA, userId: second, status: 'ACTIVE' },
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
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB, second] } } });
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

  async function sell(quantity: string, userId: string): Promise<request.Response> {
    return request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity }] });
  }

  it('records sales by two users and one by a third who is not in this pharmacy', async () => {
    const received = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: panadol, quantity: '20.000' });
    expect(received.status).toBe(201);

    expect((await sell('3', memberOfA)).status).toBe(201);
    expect((await sell('1', memberOfA)).status).toBe(201);
    expect((await sell('2', second)).status).toBe(201);
  });

  it('lists the takings per user, largest first', async () => {
    const response = await call('/reports/cashiers?from=2020-01-01&to=2030-12-31');

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      userId: string | null;
      userName: string | null;
      saleCount: number;
      gross: string;
      net: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      userId: memberOfA,
      userName: 'Mona Hassan',
      saleCount: 2,
      net: '109.40',
    });
    expect(rows[1]).toMatchObject({
      userId: second,
      userName: 'Omar Ali',
      saleCount: 1,
      net: '54.70',
    });
  });

  it('leaves a voided sale out of the takings', async () => {
    const sale = await sell('1', second);
    expect(sale.status).toBe(201);

    const voided = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${sale.body.data.id}/void`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(voided.status).toBe(200);

    const response = await call('/reports/cashiers?from=2020-01-01&to=2030-12-31');
    const omar = (response.body.data as { userId: string; saleCount: number }[]).find(
      (row) => row.userId === second,
    );
    expect(omar?.saleCount).toBe(1);
  });

  it('reads a window, and an empty one returns nothing', async () => {
    const outside = await call('/reports/cashiers?from=2020-01-01&to=2020-12-31');

    expect(outside.status).toBe(200);
    expect(outside.body.data).toEqual([]);
  });

  it('covers the last thirty days when no window is given', async () => {
    const response = await call('/reports/cashiers');

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call('B:/reports/cashiers?from=2020-01-01&to=2030-12-31');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });
});
