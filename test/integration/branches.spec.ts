import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The branches module end to end: creation, listing, lookup, the refusals, and the audit record
 * that a creation writes. Everything runs through the real guard, the real RLS-scoped transaction
 * and the real database.
 */
describe('branches module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Branches A ${suffix}`, slug: `branches-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Branches B ${suffix}`, slug: `branches-b-${suffix}` },
      })
    ).id;

    memberOfA = (
      await owner.user.create({
        data: { email: `branches-a-${suffix}@example.test`, fullName: 'A manager' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `branches-b-${suffix}@example.test`, fullName: 'B manager' },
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
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function asA(): request.Test {
    return request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);
  }

  it('creates a branch and returns it', async () => {
    const response = await request(app.getHttpServer())
      .post('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: '  Downtown  ', code: ' dt-1 ' });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ name: 'Downtown', code: 'DT-1', status: 'ACTIVE' });
  });

  it('lists the branch it just created', async () => {
    const response = await asA();

    expect(response.status).toBe(200);
    expect(response.body.data.map((branch: { code: string }) => branch.code)).toContain('DT-1');
  });

  it('writes an audit record for the creation, in the same tenant', async () => {
    const rows = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'branch.created' },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].actorUserId).toBe(memberOfA);
    expect(rows[0].entityType).toBe('branch');
  });

  it('refuses a duplicate code with a conflict', async () => {
    const response = await request(app.getHttpServer())
      .post('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: 'Second downtown', code: 'DT-1' });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already exists/i);
  });

  it('refuses an invalid body and lists every problem', async () => {
    const response = await request(app.getHttpServer())
      .post('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: '', code: 'has space' });

    expect(response.status).toBe(400);
    expect(Array.isArray(response.body.message)).toBe(true);
    expect(response.body.message.length).toBe(2);
  });

  it('returns a branch by id', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .get(`/branches/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe(id);
  });

  it("reports another tenant's branch as not found rather than forbidden", async () => {
    const list = await asA();
    const branchOfA = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .get(`/branches/${branchOfA}`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(404);
  });

  it("keeps each tenant's list to its own branches", async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);
  });

  it('renames a branch and audits the change', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/branches/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ name: 'Downtown Cairo' });

    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe('Downtown Cairo');

    const audit = await owner.auditLog.findMany({
      where: { tenantId: tenantA, action: 'branch.updated' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      changes: { name: { from: 'Downtown', to: 'Downtown Cairo' } },
    });
  });

  it('deactivates a branch', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/branches/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ status: 'INACTIVE' });

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('INACTIVE');
  });

  it('refuses an unknown field on update', async () => {
    const list = await asA();
    const id = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/branches/${id}`)
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA)
      .send({ tenantId: tenantB });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('tenantId is not a field of a branch');
  });

  it('refuses to update a branch of another tenant', async () => {
    const list = await asA();
    const branchOfA = list.body.data[0].id;

    const response = await request(app.getHttpServer())
      .patch(`/branches/${branchOfA}`)
      .set('x-dev-user-id', memberOfB)
      .set('x-tenant-id', tenantB)
      .send({ name: 'Hijacked' });

    expect(response.status).toBe(404);

    const stillThere = await owner.branch.findUniqueOrThrow({ where: { id: branchOfA } });
    expect(stillThere.name).not.toBe('Hijacked');
  });
});
