import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Who works at a branch. A membership is a person's place in the pharmacy and a branch assignment is where they
 * stand, so one member can work at two branches, and the roles they hold are the membership's, not the branch's.
 */
describe('staff module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA1: string;
  let branchA2: string;
  let branchB1: string;
  let userRequesting: string;
  let userWorker: string;
  let userInvited: string;
  let userForeign: string;
  let userOutsider: string;
  let membershipWorker: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Staff A ${suffix}`, slug: `staff-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Staff B ${suffix}`, slug: `staff-b-${suffix}` },
      })
    ).id;
    branchA1 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;
    branchA2 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Second', code: 'SECOND' } })
    ).id;
    branchB1 = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'Main', code: 'MAIN' } })
    ).id;

    async function user(label: string): Promise<string> {
      const created = await owner.user.create({
        data: { email: `staff-${label}-${suffix}@example.test`, fullName: `Staff ${label}` },
      });
      return created.id;
    }

    userRequesting = await user('requesting');
    userWorker = await user('worker');
    userInvited = await user('invited');
    userForeign = await user('foreign');
    userOutsider = await user('outsider');

    membershipWorker = (
      await owner.membership.create({
        data: { tenantId: tenantA, userId: userWorker, status: 'ACTIVE' },
      })
    ).id;
    await owner.membership.create({
      data: { tenantId: tenantA, userId: userRequesting, status: 'ACTIVE' },
    });
    await owner.membership.create({
      data: { tenantId: tenantA, userId: userInvited, status: 'INVITED' },
    });
    await owner.membership.create({
      data: { tenantId: tenantB, userId: userForeign, status: 'ACTIVE' },
    });

    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.auditLog.deleteMany({ where: { tenantId: tenants } });
    await owner.membershipBranch.deleteMany({ where: { tenantId: tenants } });
    await owner.membershipRole.deleteMany({ where: { tenantId: tenants } });
    await owner.role.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({
      where: { id: { in: [userRequesting, userWorker, userInvited, userForeign, userOutsider] } },
    });
    await app.close();
    await owner.$disconnect();
  });

  function post(path: string, tenantId = tenantA, userId = userRequesting) {
    return request(app.getHttpServer())
      .post(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  function read(path: string, tenantId = tenantA, userId = userRequesting) {
    return request(app.getHttpServer())
      .get(path)
      .set('x-dev-user-id', userId)
      .set('x-tenant-id', tenantId);
  }

  it('assigns a member to a branch and lists them', async () => {
    const assigned = await post(`/branches/${branchA1}/staff`).send({ userId: userWorker });

    expect(assigned.status).toBe(201);
    expect(assigned.body.data).toMatchObject({
      userId: userWorker,
      fullName: 'Staff worker',
      email: `staff-worker-${suffix}@example.test`,
      membershipStatus: 'ACTIVE',
      roles: [],
    });

    const list = await read(`/branches/${branchA1}/staff`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].userId).toBe(userWorker);
  });

  it('treats a second assignment of the same person as the same fact', async () => {
    const again = await post(`/branches/${branchA1}/staff`).send({ userId: userWorker });
    expect(again.status).toBe(201);

    const list = await read(`/branches/${branchA1}/staff`);
    expect(list.body.data).toHaveLength(1);

    // the audit log has one assignment for this person on this branch, not two
    const audits = await owner.auditLog.count({
      where: { tenantId: tenantA, branchId: branchA1, action: 'staff.assign' },
    });
    expect(audits).toBe(1);
  });

  it('keeps the branches apart and lets one member work at two of them', async () => {
    const second = await post(`/branches/${branchA2}/staff`).send({ userId: userWorker });
    expect(second.status).toBe(201);

    const main = await read(`/branches/${branchA1}/staff`);
    const other = await read(`/branches/${branchA2}/staff`);
    expect(main.body.data.map((row: { userId: string }) => row.userId)).toEqual([userWorker]);
    expect(other.body.data.map((row: { userId: string }) => row.userId)).toEqual([userWorker]);
  });

  it('assigns an invited member and says the membership is not active yet', async () => {
    const assigned = await post(`/branches/${branchA1}/staff`).send({ userId: userInvited });

    expect(assigned.status).toBe(201);
    expect(assigned.body.data).toMatchObject({ userId: userInvited, membershipStatus: 'INVITED' });

    const list = await read(`/branches/${branchA1}/staff`);
    expect(
      list.body.data.map((row: { fullName: string; membershipStatus: string }) => [
        row.fullName,
        row.membershipStatus,
      ]),
    ).toEqual([
      ['Staff invited', 'INVITED'],
      ['Staff worker', 'ACTIVE'],
    ]);
  });

  it('shows the roles a member holds in the pharmacy', async () => {
    const role = await owner.role.create({
      data: { tenantId: tenantA, name: `Cashier ${suffix}` },
    });
    await owner.membershipRole.create({
      data: { tenantId: tenantA, membershipId: membershipWorker, roleId: role.id },
    });

    const list = await read(`/branches/${branchA1}/staff`);
    const worker = list.body.data.find((row: { userId: string }) => row.userId === userWorker);
    expect(worker.roles).toEqual([`Cashier ${suffix}`]);
  });

  it('refuses a user who is not a member, and one from another pharmacy', async () => {
    const outsider = await post(`/branches/${branchA1}/staff`).send({ userId: userOutsider });
    expect(outsider.status).toBe(404);
    expect(outsider.body.message).toMatch(/is not a member of this pharmacy/);

    const foreign = await post(`/branches/${branchA1}/staff`).send({ userId: userForeign });
    expect(foreign.status).toBe(404);

    const bad = await post(`/branches/${branchA1}/staff`).send({ userId: 'panadol' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('userId must be a UUID');
  });

  it('refuses a branch that is not this pharmacy', async () => {
    const foreignBranch = await read(`/branches/${branchB1}/staff`);
    expect(foreignBranch.status).toBe(404);

    const unknown = await post(`/branches/${randomUUID()}/staff`).send({ userId: userWorker });
    expect(unknown.status).toBe(404);

    const otherTenant = await read(`/branches/${branchA1}/staff`, tenantB, userForeign);
    expect(otherTenant.status).toBe(404);
  });
});
