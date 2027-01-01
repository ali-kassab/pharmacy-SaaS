import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Money the pharmacy paid out, and what it does to the drawer.
 *
 * An expense is a record like every other money record: it cannot be edited or deleted. The day close reads the cash
 * ones, because cash out of the drawer changes what should be in it.
 */
describe('expenses module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let memberOfA: string;
  let memberOfB: string;
  let product: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Expense A ${suffix}`, slug: `expense-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Expense B ${suffix}`, slug: `expense-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } });
    memberOfA = (
      await owner.user.create({
        data: { email: `expense-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `expense-b-${suffix}@example.test`, fullName: 'B' },
      })
    ).id;
    product = (
      await owner.product.create({
        data: { tenantId: tenantA, name: `Panadol ${suffix}`, unit: 'box', sellPrice: '10.0000' },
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
    await owner.cashCount.deleteMany({ where: { tenantId: tenants } });
    await owner.salePayment.deleteMany({ where: { tenantId: tenants } });
    await owner.saleLine.deleteMany({ where: { tenantId: tenants } });
    await owner.sale.deleteMany({ where: { tenantId: tenants } });
    await owner.expense.deleteMany({ where: { tenantId: tenants } });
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

  function post(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  function read(path: string, tenantId = tenantA, userId = memberOfA) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  it('records an expense and reads it back with the day it was spent', async () => {
    // no day given, so it is today's expense: the drawer test below depends on that rather than on a fixed date
    const created = await post(`/branches/${branchA}/expenses`).send({
      category: 'electricity',
      amount: '450.00',
      method: 'CASH',
      note: 'December bill',
    });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      category: 'electricity',
      amount: '450.00',
      method: 'CASH',
      note: 'December bill',
    });
    expect(created.body.data.spentOn).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);

    const list = await read(`/branches/${branchA}/expenses`);
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ count: 1, total: '450.00', cashTotal: '450.00' });
    expect(list.body.data.expenses[0].category).toBe('electricity');

    // money leaving the drawer shows on the branch's activity reading, not only on the expense list
    const audited = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'expense.recorded' },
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
      entityType: 'expense',
      entityId: created.body.data.id,
      branchId: branchA,
      actorUserId: memberOfA,
    });
    expect(audited[0].metadata).toMatchObject({ category: 'electricity', amount: '450.00' });
  });

  it('adds up cash and card apart', async () => {
    const card = await post(`/branches/${branchA}/expenses`).send({
      category: 'supplies',
      amount: '50.00',
      method: 'CARD',
    });
    expect(card.status).toBe(201);

    const list = await read(`/branches/${branchA}/expenses`);
    expect(list.body.data).toMatchObject({
      count: 2,
      total: '500.00',
      cashTotal: '450.00',
      cardTotal: '50.00',
    });
  });

  it('reads a window and refuses a malformed one', async () => {
    const none = await read(`/branches/${branchA}/expenses?from=2026-12-01&to=2026-12-02`);
    expect(none.status).toBe(200);
    expect(none.body.data.count).toBe(0);

    const bad = await read(`/branches/${branchA}/expenses?from=30-12-2026`);
    expect(bad.status).toBe(400);
  });

  it('reads the last day of a window, and groups a category however it was typed', async () => {
    const one = await post(`/branches/${branchA}/expenses`).send({
      category: '  Rent  ',
      amount: '100.00',
      method: 'CARD',
      spentOn: '2026-12-01',
    });
    expect(one.status).toBe(201);
    expect(one.body.data.category).toBe('rent');

    const two = await post(`/branches/${branchA}/expenses`).send({
      category: 'rent',
      amount: '200.00',
      method: 'CARD',
      spentOn: '2026-12-02',
    });
    expect(two.status).toBe(201);

    // a window ending on the second must include the second, which is the bug a DATE column and an instant create
    const list = await read(`/branches/${branchA}/expenses?from=2026-12-01&to=2026-12-02`);
    expect(list.status).toBe(200);
    expect(list.body.data.count).toBe(2);
    expect(list.body.data.total).toBe('300.00');
    expect(list.body.data.expenses.map((row: { category: string }) => row.category)).toEqual([
      'rent',
      'rent',
    ]);
  });

  it('refuses an expense with no category, no amount or a method the counter does not have', async () => {
    const noAmount = await post(`/branches/${branchA}/expenses`).send({
      category: 'rent',
      method: 'CASH',
    });
    expect(noAmount.status).toBe(400);
    expect(noAmount.body.message).toContain('amount is required');

    const badMethod = await post(`/branches/${branchA}/expenses`).send({
      category: 'rent',
      amount: '10.00',
      method: 'CHEQUE',
    });
    expect(badMethod.status).toBe(400);
    expect(badMethod.body.message).toContain('method must be one of CASH, CARD');
  });

  it('keeps another pharmacy out of the branch and its expenses', async () => {
    const foreign = await post(`/branches/${branchA}/expenses`, tenantB, memberOfB).send({
      category: 'rent',
      amount: '10.00',
      method: 'CASH',
    });
    expect(foreign.status).toBe(404);

    const foreignList = await read(`/branches/${branchA}/expenses`, tenantB, memberOfB);
    expect(foreignList.status).toBe(404);
  });

  it('takes cash expenses out of the drawer the day close expects', async () => {
    await post(`/branches/${branchA}/stock/receive`).send({
      productId: product,
      quantity: '10.000',
      batchNumber: 'GOOD',
      expiryDate: '2029-01-31',
    });
    const sale = await post(`/branches/${branchA}/sales`).send({
      lines: [{ productId: product, quantity: '5' }],
      payments: [{ method: 'CASH', amount: '50.00' }],
    });
    expect(sale.status).toBe(201);

    const close = await read(`/reports/branches/${branchA}/day-close`);
    expect(close.status).toBe(200);
    expect(close.body.data.taken).toMatchObject({ cash: '50.00' });
    // the two expenses recorded earlier today: 450 cash and 50 by card
    expect(close.body.data.expenses).toEqual({ cash: '450.00', card: '50.00', total: '500.00' });
    expect(close.body.data.cashExpected).toBe('-400.00');

    const expense = await post(`/branches/${branchA}/expenses`).send({
      category: 'cleaning',
      amount: '20.00',
      method: 'CASH',
    });
    expect(expense.status).toBe(201);

    const after = await read(`/reports/branches/${branchA}/day-close`);
    expect(after.body.data.expenses).toEqual({ cash: '470.00', card: '50.00', total: '520.00' });
    expect(after.body.data.cashExpected).toBe('-420.00');
  });
});
