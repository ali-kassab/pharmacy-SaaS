import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { applicationRoleUrl, requireDatabaseUrl } from './support/app-role';

/**
 * Customers: one business's people, isolated from every other business, identified by their phone.
 *
 * The API that creates them is a separate task; this suite pins the shape and the isolation, because
 * a customer row that leaks across tenants is somebody's phone number in another pharmacy's hands.
 */
describe('customers schema (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let customerA: string;

  beforeAll(async () => {
    const databaseUrl = requireDatabaseUrl();
    owner = new PrismaClient({ datasourceUrl: databaseUrl });
    app = new PrismaClient({ datasourceUrl: applicationRoleUrl(databaseUrl) });

    tenantA = (
      await owner.businessTenant.create({
        data: { name: `Customer A ${suffix}`, slug: `customer-a-${suffix}` },
      })
    ).id;
    tenantB = (
      await owner.businessTenant.create({
        data: { name: `Customer B ${suffix}`, slug: `customer-b-${suffix}` },
      })
    ).id;
  });

  afterAll(async () => {
    const tenants = { in: [tenantA, tenantB] };
    await owner.customer.deleteMany({ where: { tenantId: tenants } });
    await owner.businessTenant.deleteMany({ where: { id: tenants } });
    await owner.$disconnect();
    await app.$disconnect();
  });

  async function asTenant<T>(tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return app.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx as unknown as PrismaClient);
    });
  }

  it('records a customer with a name and a phone', async () => {
    const customer = await asTenant(tenantA, (tx) =>
      tx.customer.create({
        data: {
          tenantId: tenantA,
          name: 'Mona Hassan',
          phone: `+2010${suffix.replace(/\D/g, '').slice(0, 7).padEnd(7, '0')}`,
          email: `mona-${suffix}@example.test`,
        },
      }),
    );

    customerA = customer.id;
    expect(customer.name).toBe('Mona Hassan');
    expect(customer.note).toBeNull();
  });

  it('keeps one customer per phone inside a business', async () => {
    const existing = await owner.customer.findUniqueOrThrow({ where: { id: customerA } });

    await expect(
      asTenant(tenantA, (tx) =>
        tx.customer.create({
          data: { tenantId: tenantA, name: 'Mona again', phone: existing.phone },
        }),
      ),
    ).rejects.toThrow(/unique|duplicate/i);
  });

  it('lets another business have a customer with the same phone', async () => {
    const existing = await owner.customer.findUniqueOrThrow({ where: { id: customerA } });

    const other = await asTenant(tenantB, (tx) =>
      tx.customer.create({
        data: { tenantId: tenantB, name: 'Mona elsewhere', phone: existing.phone },
      }),
    );

    expect(other.tenantId).toBe(tenantB);
  });

  it('hides one business customers from another', async () => {
    const seenByB = await asTenant(tenantB, (tx) =>
      tx.customer.findMany({ where: { tenantId: tenantA } }),
    );
    const allForB = await asTenant(tenantB, (tx) => tx.customer.findMany());

    expect(seenByB).toHaveLength(0);
    expect(allForB.map((row) => row.tenantId)).toEqual([tenantB]);
  });

  it('refuses a customer row written for another tenant', async () => {
    await expect(
      asTenant(tenantA, (tx) =>
        tx.customer.create({
          data: { tenantId: tenantB, name: 'Smuggled', phone: `+2011${suffix}` },
        }),
      ),
    ).rejects.toThrow(/row-level security/i);
  });
});
