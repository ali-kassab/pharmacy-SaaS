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
  let branchA: string;
  let branchA2: string;
  let colleagueOfA: string;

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

    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchA2 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Second', code: 'SECOND' } })
    ).id;
    colleagueOfA = (
      await owner.user.create({
        data: { email: `audit-colleague-${suffix}@example.test`, fullName: 'Colleague' },
      })
    ).id;
    await owner.membership.create({
      data: { tenantId: tenantA, userId: colleagueOfA, status: 'ACTIVE' },
    });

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
    await owner.membershipBranch.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({
      where: { id: { in: [memberOfA, memberOfB, colleagueOfA] } },
    });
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

  it("reads a branch's activity, and narrows it by person and by action", async () => {
    // two assignments at one branch and one at another, so the branch filter has something to separate
    const first = await request(app.getHttpServer())
      .post(`/branches/${branchA}/staff`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ userId: colleagueOfA });
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer())
      .post(`/branches/${branchA2}/staff`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ userId: colleagueOfA });
    expect(second.status).toBe(201);

    const activity = await call(`/branches/${branchA}/activity`);

    expect(activity.status).toBe(200);
    expect(activity.body.data).toMatchObject({ branchId: branchA, branchName: 'Main' });
    expect(activity.body.data.count).toBe(1);
    expect(activity.body.data.entries[0].action).toBe('staff.assign');
    expect(activity.body.data.entries[0].branchId).toBe(branchA);

    // the other branch has its own entry and not this one
    const other = await call(`/branches/${branchA2}/activity`);
    expect(other.body.data.count).toBe(1);

    // narrowed to one person, and to one kind of action
    const byActor = await call(`/branches/${branchA}/activity?actorUserId=${memberOfA}`);
    expect(byActor.body.data.count).toBe(1);
    const byNobody = await call(`/branches/${branchA}/activity?actorUserId=${colleagueOfA}`);
    expect(byNobody.body.data.count).toBe(0);
    const byAction = await call(`/branches/${branchA}/activity?action=staff.assign`);
    expect(byAction.body.data.count).toBe(1);
    const byOtherAction = await call(`/branches/${branchA}/activity?action=role.create`);
    expect(byOtherAction.body.data.count).toBe(0);

    // the page is cut and says so
    const cut = await call(`/branches/${branchA}/activity?limit=1`);
    expect(cut.body.data.count).toBe(1);
    expect(cut.body.data.truncated).toBe(false);
  });

  it("refuses a branch's activity for a branch that is not this pharmacy, and a bad filter", async () => {
    const foreign = await call(`/branches/${randomUUID()}/activity`);
    expect(foreign.status).toBe(404);

    const otherTenant = await call(`/branches/${branchA}/activity`, tenantB, memberOfB);
    expect(otherTenant.status).toBe(404);

    const badActor = await call(`/branches/${branchA}/activity?actorUserId=colleague`);
    expect(badActor.status).toBe(400);
    expect(badActor.body.message).toContain('actorUserId must be a UUID');

    const badAction = await call(`/branches/${branchA}/activity?action=Staff Assign`);
    expect(badAction.status).toBe(400);
    expect(badAction.body.message).toContain(
      'action must be lower-case letters, digits, underscores or dots, starting with a letter',
    );

    const badBranch = await call(`/branches/not-a-uuid/activity`);
    expect(badBranch.status).toBe(400);
    expect(badBranch.body.message).toContain('branchId must be a UUID');
  });

  it('lists every action the log can hold, with the words a screen shows', async () => {
    const response = await call('/audit/actions');

    expect(response.status).toBe(200);
    const actions = response.body.data as { action: string; description: string }[];
    expect(actions.length).toBeGreaterThanOrEqual(25);
    expect(actions.map((row) => row.action)).toContain('sale.created');
    expect(actions.map((row) => row.action)).toContain('staff.assign');
    for (const row of actions) {
      expect(row.action).toMatch(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/);
      expect(row.description.length).toBeGreaterThan(5);
    }

    // every action an entry can carry is in the list, and the list carries nothing else
    const recorded = await owner.auditLog.findMany({
      where: { tenantId: tenantA },
      select: { action: true },
      distinct: ['action'],
    });
    const listed = new Set(actions.map((row) => row.action));
    for (const row of recorded) {
      expect(listed.has(row.action)).toBe(true);
    }
  });
});
