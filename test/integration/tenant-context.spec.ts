import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * The acceptance test for owner decision D1, Shape A, and for the five conditions he set:
 *
 * 1. a tenant id from the client is never trusted as authority;
 * 2. with no trusted tenant context the request fails, and there is no default tenant;
 * 3. the user's membership of the named pharmacy is checked before anything runs;
 * 4. the tenant is set inside the same transaction that runs the protected queries;
 * 5. isolation between two pharmacies is tested, including the missing-context and unauthorised
 *    cases.
 *
 * The application under test connects as the restricted role, so Row-Level Security is actually in
 * force rather than bypassed by a superuser.
 */
describe('tenant context (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let branchA: string;
  let branchA2: string;
  let branchB: string;
  let memberOfA: string;
  let memberOfB: string;
  let memberOfNothing: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Context A ${suffix}`, slug: `context-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Context B ${suffix}`, slug: `context-b-${suffix}` },
      })
    ).id;

    branchA = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'A main', code: 'MAIN' } })
    ).id;
    branchA2 = (
      await owner.branch.create({ data: { tenantId: tenantA, name: 'A second', code: 'SECOND' } })
    ).id;
    branchB = (
      await owner.branch.create({ data: { tenantId: tenantB, name: 'B main', code: 'MAIN' } })
    ).id;

    memberOfA = (
      await owner.user.create({
        data: { email: `a-${suffix}@example.test`, fullName: 'Member of A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `b-${suffix}@example.test`, fullName: 'Member of B' },
      })
    ).id;
    memberOfNothing = (
      await owner.user.create({
        data: { email: `n-${suffix}@example.test`, fullName: 'Member of nothing' },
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
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.branch.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({
      where: { id: { in: [memberOfA, memberOfB, memberOfNothing] } },
    });
    await app.close();
    await owner.$disconnect();
  });

  it('returns only the branches of the tenant the user belongs to', async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(200);
    expect(response.body.data.map((branch: { id: string }) => branch.id).sort()).toEqual(
      [branchA, branchA2].sort(),
    );
  });

  it('refuses a tenant the user is not a member of, even though the tenant id is real', async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfA)
      .set('x-tenant-id', tenantB);

    expect(response.status).toBe(403);
    expect(response.body.message).toMatch(/not an active member/i);
    expect(JSON.stringify(response.body)).not.toContain(branchB);
  });

  it('refuses a user with no membership at all', async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfNothing)
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(403);
  });

  it('fails when there is no authenticated user context', async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-tenant-id', tenantA);

    expect(response.status).toBe(401);
    expect(response.body.requestId).toBeDefined();
  });

  it('fails when no tenant is selected, with no default tenant behind it', async () => {
    const response = await request(app.getHttpServer())
      .get('/branches')
      .set('x-dev-user-id', memberOfA);

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/No tenant selected/i);
  });

  it('keeps two pharmacies isolated under concurrent requests on pooled connections', async () => {
    const calls = Array.from({ length: 10 }, (_, index) => {
      const isA = index % 2 === 0;
      return request(app.getHttpServer())
        .get('/branches')
        .set('x-dev-user-id', isA ? memberOfA : memberOfB)
        .set('x-tenant-id', isA ? tenantA : tenantB)
        .then((response) => ({ isA, response }));
    });

    const results = await Promise.all(calls);

    for (const { isA, response } of results) {
      expect(response.status).toBe(200);
      const ids = response.body.data.map((branch: { id: string }) => branch.id);
      if (isA) {
        expect(ids.sort()).toEqual([branchA, branchA2].sort());
        expect(ids).not.toContain(branchB);
      } else {
        expect(ids).toEqual([branchB]);
        expect(ids).not.toContain(branchA);
      }
    }
  });
});
