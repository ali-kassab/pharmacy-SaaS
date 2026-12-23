import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Branch performance through the API: what each branch took in a window, compared across branches.
 *
 * The figures are read from real sales written through the sales endpoint, so this suite also proves the
 * grouping agrees with the individual sale totals.
 */
describe('reports module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchMain: string;
  let branchSecond: string;
  let memberOfA: string;
  let memberOfB: string;
  let productA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Reports A ${suffix}`, slug: `reports-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Reports B ${suffix}`, slug: `reports-b-${suffix}` },
      })
    ).id;
    branchMain = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchSecond = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Second', code: 'SECOND' } })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `reports-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `reports-b-${suffix}@example.test`, fullName: 'B' },
      })
    ).id;
    productA = (
      await owner.product.create({
        data: {
          tenantId: tenantA,
          name: `Reports product ${suffix}`,
          unit: 'box',
          sellPrice: '10.0000',
        },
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
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
    await owner.stockMovement.deleteMany({ where: { tenantId: tenants } });
    await owner.stockBatch.deleteMany({ where: { tenantId: tenants } });
    await owner.stockItem.deleteMany({ where: { tenantId: tenants } });
    await owner.product.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  async function receive(branchId: string, quantity: string): Promise<void> {
    const response = await request(app.getHttpServer())
      .post(`/branches/${branchId}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: productA, quantity });
    expect(response.status).toBe(201);
  }

  async function sell(branchId: string, quantity: string, discount?: string) {
    return request(app.getHttpServer())
      .post(`/branches/${branchId}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        lines: [{ productId: productA, quantity, ...(discount === undefined ? {} : { discount }) }],
      });
  }

  it('reports each branch that sold, largest net first', async () => {
    await receive(branchMain, '10.000');
    await receive(branchSecond, '10.000');

    expect((await sell(branchMain, '3')).status).toBe(201);
    expect((await sell(branchMain, '1', '2.00')).status).toBe(201);
    expect((await sell(branchSecond, '1')).status).toBe(201);

    const response = await request(app.getHttpServer())
      .get('/reports/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    const rows = response.body.data as {
      branchId: string;
      branchName: string;
      count: number;
      net: string;
      discounts: string;
    }[];

    expect(rows.map((row) => row.branchName)).toEqual(['Main', 'Second']);
    expect(rows[0]).toMatchObject({
      branchId: branchMain,
      count: 2,
      net: '38.00',
      discounts: '2.00',
    });
    expect(rows[1]).toMatchObject({ branchId: branchSecond, count: 1, net: '10.00' });
  });

  it('agrees with the individual sale totals', async () => {
    const response = await request(app.getHttpServer())
      .get('/reports/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    const sales = await owner.sale.findMany({ where: { tenantId: tenantA, branchId: branchMain } });
    const expected = sales.reduce((sum, sale) => sum + Number(sale.total), 0);

    expect(Number(response.body.data[0].net)).toBeCloseTo(expected, 2);
  });

  it('reports nothing for a window with no sales', async () => {
    const response = await request(app.getHttpServer())
      .get('/reports/branches?from=2020-01-01&to=2020-01-01')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('keeps another pharmacy out and refuses a bad window', async () => {
    const foreign = await request(app.getHttpServer())
      .get('/reports/branches')
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);
    expect(foreign.status).toBe(200);
    expect(foreign.body.data).toEqual([]);

    const backwards = await request(app.getHttpServer())
      .get('/reports/branches?from=2026-12-23&to=2026-12-22')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(backwards.status).toBe(400);
    expect(backwards.body.message).toContain('from must not be later than to');
  });

  it('reports one row per Cairo day across both branches', async () => {
    const response = await request(app.getHttpServer())
      .get('/reports/days')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    const rows = response.body.data as { day: string; count: number; net: string }[];

    // Three sales were written by the earlier tests: two at Main and one at Second, all today in Cairo.
    const totalCount = rows.reduce((sum, row) => sum + row.count, 0);
    const sales = await owner.sale.count({
      where: { tenantId: tenantA, status: 'COMPLETED' },
    });
    expect(totalCount).toBe(sales);

    const branch = await request(app.getHttpServer())
      .get('/reports/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    const branchNet = (branch.body.data as { net: string }[]).reduce(
      (sum, row) => sum + Number(row.net),
      0,
    );
    const dayNet = rows.reduce((sum, row) => sum + Number(row.net), 0);
    expect(dayNet).toBeCloseTo(branchNet, 2);
  });

  it('puts a sale just after Cairo midnight on its own day', async () => {
    const sale = await owner.sale.findFirstOrThrow({
      where: { tenantId: tenantA, branchId: branchMain },
      orderBy: { createdAt: 'asc' },
    });
    await owner.sale.update({
      where: { id: sale.id },
      data: { createdAt: new Date('2026-12-21T22:30:00.000Z') },
    });

    const response = await request(app.getHttpServer())
      .get('/reports/days?from=2026-12-22&to=2026-12-22')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    expect((response.body.data as { day: string }[]).map((row) => row.day)).toContain('2026-12-22');

    const twentyFirst = await request(app.getHttpServer())
      .get('/reports/days?from=2026-12-21&to=2026-12-21')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(twentyFirst.body.data).toEqual([]);
  });

  it('reports nothing for another pharmacy and for an empty window', async () => {
    const foreign = await request(app.getHttpServer())
      .get('/reports/days')
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);
    expect(foreign.status).toBe(200);
    expect(foreign.body.data).toEqual([]);

    const old = await request(app.getHttpServer())
      .get('/reports/days?from=2020-01-01&to=2020-01-01')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(old.body.data).toEqual([]);
  });
});
