import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The pharmacy's own roles and who holds them. A role is the pharmacy's word for a job, not a permission: nothing here
 * grants access, it records what a person is in this pharmacy.
 */
describe('roles module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let userRequesting: string;
  let userWorker: string;
  let userForeign: string;
  let userOutsider: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Roles A ${suffix}`, slug: `roles-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Roles B ${suffix}`, slug: `roles-b-${suffix}` },
      })
    ).id;
    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'Main', code: 'MAIN' } })
    ).id;

    async function user(label: string): Promise<string> {
      const created = await owner.user.create({
        data: { email: `roles-${label}-${suffix}@example.test`, fullName: `Roles ${label}` },
      });
      return created.id;
    }

    userRequesting = await user('requesting');
    userWorker = await user('worker');
    userForeign = await user('foreign');
    userOutsider = await user('outsider');

    await owner.membership.createMany({
      data: [
        { tenantId: tenantA, userId: userRequesting, status: 'ACTIVE' },
        { tenantId: tenantA, userId: userWorker, status: 'ACTIVE' },
        { tenantId: tenantB, userId: userForeign, status: 'ACTIVE' },
      ],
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
      where: { id: { in: [userRequesting, userWorker, userForeign, userOutsider] } },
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

  it('creates a role, lists it, and refuses a second role with the same name', async () => {
    const created = await post('/roles').send({
      name: 'Cashier',
      description: 'Works the counter',
    });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: 'Cashier',
      description: 'Works the counter',
      memberCount: 0,
    });

    const duplicate = await post('/roles').send({ name: '  Cashier  ' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.message).toMatch(/already has a role called Cashier/);

    const list = await read('/roles');
    expect(list.status).toBe(200);
    expect(list.body.data.map((role: { name: string }) => role.name)).toContain('Cashier');
  });

  it('gives a member a role and shows it in the staff list', async () => {
    const role = await post('/roles').send({ name: 'Pharmacist' });
    expect(role.status).toBe(201);

    const granted = await post(`/members/${userWorker}/roles`).send({ roleId: role.body.data.id });

    expect(granted.status).toBe(201);
    expect(granted.body.data).toMatchObject({ userId: userWorker, roles: ['Pharmacist'] });

    // a member has to be on a branch to appear in its staff list, which is the branch module's job
    await owner.membershipBranch.create({
      data: {
        tenantId: tenantA,
        branchId: branchA,
        membershipId: (await owner.membership.findUnique({
          where: { tenantId_userId: { tenantId: tenantA, userId: userWorker } },
          select: { id: true },
        }))!.id,
      },
    });

    const staff = await read(`/branches/${branchA}/staff`);
    expect(staff.status).toBe(200);
    expect(staff.body.data[0]).toMatchObject({ userId: userWorker, roles: ['Pharmacist'] });
  });

  it('treats giving the same role twice as the same fact', async () => {
    const role = await owner.role.findFirst({
      where: { tenantId: tenantA, name: 'Pharmacist' },
      select: { id: true },
    });

    const again = await post(`/members/${userWorker}/roles`).send({ roleId: role!.id });
    expect(again.status).toBe(201);
    expect(again.body.data.roles).toEqual(['Pharmacist']);

    expect(
      await owner.auditLog.count({
        where: { tenantId: tenantA, action: 'member.role.grant' },
      }),
    ).toBe(1);
  });

  it('counts the members who hold a role', async () => {
    const list = await read('/roles');
    const pharmacist = list.body.data.find((role: { name: string }) => role.name === 'Pharmacist');
    expect(pharmacist.memberCount).toBe(1);
  });

  it('takes a role away, and refuses to take away one that is not held', async () => {
    const role = await owner.role.findFirst({
      where: { tenantId: tenantA, name: 'Pharmacist' },
      select: { id: true },
    });

    const revoked = await request(app.getHttpServer())
      .delete(`/members/${userWorker}/roles/${role!.id}`)
      .set('x-dev-user-id', userRequesting)
      .set('x-tenant-id', tenantA);

    expect(revoked.status).toBe(200);
    expect(revoked.body.data.roles).toEqual([]);

    const again = await request(app.getHttpServer())
      .delete(`/members/${userWorker}/roles/${role!.id}`)
      .set('x-dev-user-id', userRequesting)
      .set('x-tenant-id', tenantA);

    expect(again.status).toBe(404);
    expect(again.body.message).toMatch(/does not hold the role Pharmacist/);

    expect(
      await owner.auditLog.count({
        where: { tenantId: tenantA, action: 'member.role.revoke' },
      }),
    ).toBe(1);
  });

  it('refuses a role or a member that is not in this pharmacy', async () => {
    const stranger = await post(`/members/${userOutsider}/roles`).send({ roleId: randomUUID() });
    expect(stranger.status).toBe(404);
    expect(stranger.body.message).toMatch(/is not a member of this pharmacy/);

    const unknownRole = await post(`/members/${userWorker}/roles`).send({ roleId: randomUUID() });
    expect(unknownRole.status).toBe(404);
    expect(unknownRole.body.message).toMatch(/is not a role in this pharmacy/);

    const foreign = await post(`/members/${userForeign}/roles`, tenantA).send({
      roleId: randomUUID(),
    });
    expect(foreign.status).toBe(404);

    const badBody = await post(`/members/${userWorker}/roles`).send({ roleId: 'cashier' });
    expect(badBody.status).toBe(400);
    expect(badBody.body.message).toContain('roleId must be a UUID');
  });
});
