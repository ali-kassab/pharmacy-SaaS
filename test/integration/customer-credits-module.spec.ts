import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Store credit for a customer, which is what a return becomes when the sale cannot be found.
 *
 * No stock moves: without the sale there is no way to know the box came off this shelf. The note records the amount,
 * the reason and the branch, and the balance is the sum of the notes.
 */
describe('customer credits module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchB: string;
  let memberOfA: string;
  let memberOfB: string;
  let customerA: string;
  let customerB: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Credit A ${suffix}`, slug: `credit-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Credit B ${suffix}`, slug: `credit-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `credit-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `credit-b-${suffix}@example.test`, fullName: 'B' },
      })
    ).id;
    customerA = (
      await owner.customer.create({
        data: { tenantId: tenantA, name: `Sara ${suffix}`, phone: `+2010${suffix}` },
      })
    ).id;
    customerB = (
      await owner.customer.create({
        data: { tenantId: tenantB, name: `Other ${suffix}`, phone: `+2011${suffix}` },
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
    await owner.customerCredit.deleteMany({ where: { tenantId: tenants } });
    await owner.customer.deleteMany({ where: { tenantId: tenants } });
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

  it('gives a customer store credit and reports the balance', async () => {
    const response = await post(`/customers/${customerA}/credits`).send({
      branchId: branchA,
      amount: '25.00',
      reason: 'returned without a receipt',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      customerId: customerA,
      balance: '25.00',
    });
    expect(response.body.data.notes[0]).toMatchObject({
      branchId: branchA,
      amount: '25.00',
      reason: 'returned without a receipt',
    });
  });

  it('adds up a second note, newest first', async () => {
    const response = await post(`/customers/${customerA}/credits`).send({
      branchId: branchA,
      amount: '15.00',
      reason: 'goodwill on a late delivery',
    });

    expect(response.status).toBe(201);
    expect(response.body.data.balance).toBe('40.00');
    expect(response.body.data.notes).toHaveLength(2);
    expect(response.body.data.notes[0].amount).toBe('15.00');
    expect(response.body.data.notes[1].amount).toBe('25.00');
  });

  it('reads the notes back on their own', async () => {
    const response = await read(`/customers/${customerA}/credits`);

    expect(response.status).toBe(200);
    expect(response.body.data.balance).toBe('40.00');
    expect(response.body.data.notes).toHaveLength(2);
  });

  it('refuses a credit of nothing, and a credit with no reason', async () => {
    const nothing = await post(`/customers/${customerA}/credits`).send({
      branchId: branchA,
      amount: '0',
      reason: 'goodwill',
    });
    expect(nothing.status).toBe(400);
    expect(nothing.body.message).toContain(
      'amount must be a positive amount with at most two decimal places',
    );

    const noReason = await post(`/customers/${customerA}/credits`).send({
      branchId: branchA,
      amount: '5.00',
    });
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toContain('reason is required and must be at least 3 characters');
  });

  it('refuses a branch of another pharmacy', async () => {
    const response = await post(`/customers/${customerA}/credits`).send({
      branchId: branchB,
      amount: '5.00',
      reason: 'wrong branch',
    });

    expect(response.status).toBe(404);
    expect(response.body.message).toMatch(/Branch not found/);
  });

  it('keeps another pharmacy out of the customer entirely', async () => {
    const response = await post(`/customers/${customerB}/credits`, tenantB, memberOfB).send({
      branchId: branchB,
      amount: '5.00',
      reason: 'their own customer',
    });
    expect(response.status).toBe(201);

    const foreign = await post(`/customers/${customerB}/credits`).send({
      branchId: branchA,
      amount: '5.00',
      reason: 'not mine',
    });
    expect(foreign.status).toBe(404);

    const foreignRead = await read(`/customers/${customerB}/credits`);
    expect(foreignRead.status).toBe(404);
  });
});
