import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';
import { today as todayInDisplayZone } from './support/dates';

/**
 * A branch's day close through the API: what the day took, what was voided while the till was open, and how much the
 * shelf moved.
 */
describe('branch day close (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let branchA: string;
  let panadol: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Close A ${suffix}`, slug: `close-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Close B ${suffix}`, slug: `close-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({ data: { email: `close-a-${suffix}@example.test`, fullName: 'A' } })
    ).id;
    memberOfB = (
      await owner.user.create({ data: { email: `close-b-${suffix}@example.test`, fullName: 'B' } })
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
    await owner.cashCount.deleteMany({ where: { tenantId: tenants } });
    await owner.saleReturnLine.deleteMany({ where: { tenantId: tenants } });
    await owner.saleReturn.deleteMany({ where: { tenantId: tenants } });
    await owner.salePayment.deleteMany({ where: { tenantId: tenants } });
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

  it('takes sales and voids one, so the day has both', async () => {
    const received = await request(app.getHttpServer())
      .post(`/branches/${branchA}/stock/receive`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ productId: panadol, quantity: '20.000' });
    expect(received.status).toBe(201);

    const kept = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity: '2' }] });
    expect(kept.status).toBe(201);

    const mistake = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity: '3' }] });
    expect(mistake.status).toBe(201);

    const voided = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${mistake.body.data.id}/void`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
    expect(voided.status).toBe(200);
  });

  it('gathers the day: takings, voids and shelf movements', async () => {
    const today = todayInDisplayZone();
    const response = await call(`/reports/branches/${branchA}/day-close`);

    expect(response.status).toBe(200);
    const close = response.body.data;
    expect(close).toMatchObject({
      branchId: branchA,
      branchName: 'Main',
      saleCount: 1,
      gross: '54.70',
      discounts: '0.00',
      net: '54.70',
      voidCount: 1,
      voidValue: '82.05',
      cashReconciled: true,
    });
    // neither sale sent a tender, so the day knows what it took and not how: reported, not assumed paid
    expect(close.taken).toEqual({ cash: '0.00', card: '0.00', total: '0.00' });
    expect(close.untendered).toBe('54.70');
    // and the sales behind that figure, so the gap can be worked through one by one
    expect(close.untenderedCount).toBe(1);
    expect(close.untenderedSales).toHaveLength(1);
    expect(close.untenderedSales[0]).toMatchObject({ total: '54.70' });
    expect(close.note).toContain(
      'Cash expected is cash taken, less cash refunded, less cash paid out',
    );
    expect(close.day).toBe(today);
    expect(close.stockMovementCount).toBe(4);
    expect(close.firstSaleAt).not.toBeNull();
  });

  it('counts the drawer: cash taken less cash refunded, and store credit apart', async () => {
    const sale = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({
        lines: [{ productId: panadol, quantity: '2' }],
        payments: [
          { method: 'CASH', amount: '40.00' },
          { method: 'CARD', amount: '14.70' },
        ],
      });
    expect(sale.status).toBe(201);

    // a split sale falls to store credit, so the drawer is not touched by this one
    const returned = await request(app.getHttpServer())
      .post(`/branches/${branchA}/sales/${sale.body.data.id}/returns`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ lines: [{ productId: panadol, quantity: '1' }], reason: 'one box came back' });
    expect(returned.status).toBe(201);
    expect(returned.body.data.refundMethod).toBe('STORE_CREDIT');

    const response = await call(`/reports/branches/${branchA}/day-close`);

    expect(response.status).toBe(200);
    const close = response.body.data;
    expect(close.taken).toEqual({ cash: '40.00', card: '14.70', total: '54.70' });
    expect(close.refunded).toEqual({
      cash: '0.00',
      card: '0.00',
      storeCredit: '27.35',
      total: '27.35',
    });
    expect(close.cashExpected).toBe('40.00');
    expect(close.untendered).toBe('54.70');
    // the sale with tenders is not in the gap, and neither is the voided one
    expect(close.untenderedCount).toBe(1);
    expect(close.untenderedSales.map((row: { total: string }) => row.total)).toEqual(['54.70']);
    expect(close.cashReconciled).toBe(true);
  });

  it('records what was counted against what the day expected, and reports it with the close', async () => {
    const counted = await request(app.getHttpServer())
      .post(`/reports/branches/${branchA}/cash-counts`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ countedAmount: '35.00', note: 'five short at the end of the shift' });

    expect(counted.status).toBe(201);
    expect(counted.body.data).toMatchObject({
      countedAmount: '35.00',
      expectedAmount: '40.00',
      difference: '-5.00',
      note: 'five short at the end of the shift',
    });

    const close = await call(`/reports/branches/${branchA}/day-close`);
    expect(close.status).toBe(200);
    expect(close.body.data.cashCount).toMatchObject({
      countedAmount: '35.00',
      expectedAmount: '40.00',
      difference: '-5.00',
    });

    // counting the drawer is a money act, so it goes on the branch's activity reading as well as the cash count row
    const audited = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'cash_count.recorded' },
      select: {
        entityType: true,
        entityId: true,
        branchId: true,
        actorUserId: true,
        metadata: true,
      },
    });
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      entityType: 'cash_count',
      entityId: counted.body.data.id,
      branchId: branchA,
      actorUserId: memberOfA,
    });
    expect(audited[0].metadata).toMatchObject({
      counted: '35.00',
      expected: '40.00',
      difference: '-5.00',
    });
  });

  it('counts a shift inside the day, and the close reports every count of the day', async () => {
    const today = todayInDisplayZone();

    const shift = await request(app.getHttpServer())
      .post(`/reports/branches/${branchA}/cash-counts`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ date: today, from: '09:00', until: '17:00', countedAmount: '10.00' });

    expect(shift.status).toBe(201);
    expect(shift.body.data).toMatchObject({ day: today, wholeDay: false, countedAmount: '10.00' });

    const close = await call(`/reports/branches/${branchA}/day-close`);
    expect(close.status).toBe(200);
    // the shift count is the newest, and the day count is still in the list
    expect(close.body.data.cashCount.wholeDay).toBe(false);
    expect(close.body.data.cashCounts).toHaveLength(2);
    expect(
      close.body.data.cashCounts.filter((row: { wholeDay: boolean }) => row.wholeDay),
    ).toHaveLength(1);
  });

  it('refuses a window that ends before it starts', async () => {
    const response = await request(app.getHttpServer())
      .post(`/reports/branches/${branchA}/cash-counts`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ countedAmount: '10.00', from: '17:00', until: '09:00' });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('until must be later than from');
  });

  it('refuses a count that is not an amount, and a branch that is not there', async () => {
    const malformed = await request(app.getHttpServer())
      .post(`/reports/branches/${branchA}/cash-counts`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ countedAmount: 'about forty' });

    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain(
      'countedAmount must be an amount with at most two decimal places',
    );

    const missing = await request(app.getHttpServer())
      .post(`/reports/branches/${randomUUID()}/cash-counts`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ countedAmount: '10.00' });

    expect(missing.status).toBe(404);
  });

  it('reads the day it is asked for, and an empty day reads as zero', async () => {
    const response = await call(`/reports/branches/${branchA}/day-close?date=2020-01-01`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      day: '2020-01-01',
      saleCount: 0,
      net: '0.00',
      voidCount: 0,
      voidValue: '0.00',
      stockMovementCount: 0,
      firstSaleAt: null,
    });
  });

  it('refuses a date that is not a day, and a branch that is not there', async () => {
    const badDate = await call(`/reports/branches/${branchA}/day-close?date=25-12-2026`);
    expect(badDate.status).toBe(400);
    expect(badDate.body.message).toContain('date must be a calendar date like 2026-12-25');

    const malformed = await call('/reports/branches/not-a-uuid/day-close');
    expect(malformed.status).toBe(400);

    const missing = await call(`/reports/branches/${randomUUID()}/day-close`);
    expect(missing.status).toBe(404);
  });

  it('shows another pharmacy nothing', async () => {
    const response = await call(`B:/reports/branches/${branchA}/day-close`);

    expect(response.status).toBe(404);
  });
});
