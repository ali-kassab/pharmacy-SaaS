import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { requireDatabaseUrl } from './support/app-role';

/**
 * Customers through the API: created, found, corrected, and kept inside the pharmacy that owns them.
 *
 * The personal data here is a phone number, so the two tests that matter most are the ones that keep
 * one pharmacy from reading another's customer and the ones that show the audit log records that a
 * customer changed without recording their number.
 */
describe('customers module (integration)', () => {
  let app: INestApplication;
  let owner: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  const phone = `+2010${suffix.replace(/\D/g, '').slice(0, 7).padEnd(7, '0')}`;

  let tenantA: string;
  let tenantB: string;
  let memberOfA: string;
  let memberOfB: string;
  let customerA: string;

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: requireDatabaseUrl() });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Customers A ${suffix}`, slug: `customers-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Customers B ${suffix}`, slug: `customers-b-${suffix}` },
      })
    ).id;
    memberOfA = (
      await owner.user.create({
        data: { email: `customers-a-${suffix}@example.test`, fullName: 'A' },
      })
    ).id;
    memberOfB = (
      await owner.user.create({
        data: { email: `customers-b-${suffix}@example.test`, fullName: 'B' },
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
    await owner.customer.deleteMany({ where: { tenantId: tenants } });
    await owner.membership.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.user.deleteMany({ where: { id: { in: [memberOfA, memberOfB] } } });
    await app.close();
    await owner.$disconnect();
  });

  function call(method: 'get' | 'post' | 'patch', path: string, body?: object) {
    const agent = request(app.getHttpServer());
    const tenantId = path.startsWith('B:') ? tenantB : tenantA;
    const userId = path.startsWith('B:') ? memberOfB : memberOfA;
    const url = path.replace(/^B:/, '');

    const withHeaders =
      method === 'get' ? agent.get(url) : method === 'post' ? agent.post(url) : agent.patch(url);

    const sent = withHeaders.set('x-dev-user-id', userId).set('x-tenant-id', tenantId);
    return body === undefined ? sent : sent.send(body);
  }

  it('creates a customer', async () => {
    const response = await call('post', '/customers', {
      name: 'Mona Hassan',
      phone,
      email: `mona-${suffix}@example.test`,
      note: 'prefers evening delivery',
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      name: 'Mona Hassan',
      phone,
      email: `mona-${suffix}@example.test`,
      note: 'prefers evening delivery',
    });
    customerA = response.body.data.id;
  });

  it('refuses a second customer with the same phone in the same pharmacy', async () => {
    const response = await call('post', '/customers', { name: 'Mona again', phone });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/already exists/);
  });

  it('lists and reads the customer back', async () => {
    const list = await call('get', '/customers');
    expect(list.status).toBe(200);
    expect(list.body.data.map((row: { id: string }) => row.id)).toContain(customerA);

    const single = await call('get', `/customers/${customerA}`);
    expect(single.status).toBe(200);
    expect(single.body.data.name).toBe('Mona Hassan');
  });

  it('corrects a name and clears the note', async () => {
    const response = await call('patch', `/customers/${customerA}`, {
      name: 'Mona H. Hassan',
      note: null,
    });

    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe('Mona H. Hassan');
    expect(response.body.data.note).toBeNull();
  });

  it('records the change in the audit log without the phone number', async () => {
    const entries = await owner.auditLog.findMany({
      where: { tenantId: tenantA, entityType: 'customer' },
      orderBy: { createdAt: 'asc' },
    });

    expect(entries.map((entry) => entry.action)).toEqual(['customer.created', 'customer.updated']);
    const updated = entries[1];
    expect(updated.metadata).toEqual({ changed: ['name', 'note'] });
    expect(JSON.stringify(entries)).not.toContain(phone);
  });

  it('refuses an empty update and a malformed id', async () => {
    const empty = await call('patch', `/customers/${customerA}`, {});
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('nothing to update: send name, phone, email or note');

    const malformed = await call('get', '/customers/not-a-uuid');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toContain('id must be a UUID');
  });

  it('keeps one pharmacy from reading another pharmacy customer', async () => {
    const read = await call('get', `B:/customers/${customerA}`);
    expect(read.status).toBe(404);

    const list = await call('get', 'B:/customers');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
  });

  it('lets another pharmacy keep a customer with the same phone', async () => {
    const response = await call('post', 'B:/customers', { name: 'Mona elsewhere', phone });

    expect(response.status).toBe(201);
    expect(response.body.data.phone).toBe(phone);
  });

  it('refuses a customer with no name', async () => {
    const response = await call('post', '/customers', { phone: `${phone}9` });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain('name is required');
  });
});
