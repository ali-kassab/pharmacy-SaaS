import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Integration test for the tenancy and identity core against a real PostgreSQL.
 *
 * The point of this suite is the isolation guarantee, not the happy path alone:
 * composite foreign keys must make it impossible to attach a row in one tenant to
 * a parent in another tenant. Row-Level Security is NOT implemented yet and is not
 * claimed by these tests.
 */
describe('tenancy and identity (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const suffix = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    await app.init();
    prisma = app.get(PrismaService);

    const tenantA = await prisma.businessTenant.create({
      data: { name: `Pharmacy A ${suffix}`, slug: `pharmacy-a-${suffix}` },
    });
    const tenantB = await prisma.businessTenant.create({
      data: { name: `Pharmacy B ${suffix}`, slug: `pharmacy-b-${suffix}` },
    });
    const branchA = await prisma.branch.create({
      data: { tenantId: tenantA.id, name: 'Main', code: 'MAIN' },
    });
    const branchB = await prisma.branch.create({
      data: { tenantId: tenantB.id, name: 'Main', code: 'MAIN' },
    });
    const user = await prisma.user.create({
      data: { email: `owner-${suffix}@example.test`, fullName: 'Owner One' },
    });
    const membershipA = await prisma.membership.create({
      data: { tenantId: tenantA.id, userId: user.id, status: 'ACTIVE' },
    });
    const membershipB = await prisma.membership.create({
      data: { tenantId: tenantB.id, userId: user.id, status: 'ACTIVE' },
    });
    const roleA = await prisma.role.create({
      data: { tenantId: tenantA.id, name: 'Owner' },
    });
    const permission = await prisma.permission.create({
      data: { key: `sales.create.${suffix}` },
    });

    Object.assign(ids, {
      tenantA: tenantA.id,
      tenantB: tenantB.id,
      branchA: branchA.id,
      branchB: branchB.id,
      user: user.id,
      membershipA: membershipA.id,
      membershipB: membershipB.id,
      roleA: roleA.id,
      permission: permission.id,
    });
  });

  afterAll(async () => {
    // Reverse order: children before parents. onDelete: Restrict on tenants is deliberate.
    const tenants = { in: [ids.tenantA, ids.tenantB] };
    await prisma.membershipBranch.deleteMany({ where: { tenantId: tenants } });
    await prisma.membershipRole.deleteMany({ where: { tenantId: tenants } });
    await prisma.rolePermission.deleteMany({ where: { tenantId: tenants } });
    await prisma.membership.deleteMany({ where: { tenantId: tenants } });
    await prisma.role.deleteMany({ where: { tenantId: tenants } });
    await prisma.branch.deleteMany({ where: { tenantId: tenants } });
    await prisma.businessTenant.deleteMany({ where: { id: tenants } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
    await prisma.permission.deleteMany({ where: { id: ids.permission } });
    await app.close();
  });

  it('creates two tenants, a branch each, and one user with a membership in both', async () => {
    const memberships = await prisma.membership.findMany({ where: { userId: ids.user } });
    const branches = await prisma.branch.findMany({
      where: { tenantId: { in: [ids.tenantA, ids.tenantB] } },
    });

    expect(memberships).toHaveLength(2);
    expect(branches).toHaveLength(2);
    expect(new Set(memberships.map((m) => m.tenantId))).toEqual(
      new Set([ids.tenantA, ids.tenantB]),
    );
  });

  it('rejects a membership pointing at a branch of another tenant', async () => {
    await expect(
      prisma.membershipBranch.create({
        data: {
          membershipId: ids.membershipA,
          tenantId: ids.tenantA,
          branchId: ids.branchB,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('rejects a role of another tenant attached to a membership', async () => {
    const foreignRole = await prisma.role.create({
      data: { tenantId: ids.tenantB, name: `Cashier ${suffix}` },
    });

    await expect(
      prisma.membershipRole.create({
        data: { membershipId: ids.membershipA, tenantId: ids.tenantA, roleId: foreignRole.id },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });

    await prisma.role.delete({ where: { id: foreignRole.id } });
  });

  it('accepts a role and a branch that belong to the same tenant', async () => {
    await prisma.rolePermission.create({
      data: { roleId: ids.roleA, tenantId: ids.tenantA, permissionId: ids.permission },
    });
    await prisma.membershipRole.create({
      data: { membershipId: ids.membershipA, tenantId: ids.tenantA, roleId: ids.roleA },
    });
    await prisma.membershipBranch.create({
      data: { membershipId: ids.membershipA, tenantId: ids.tenantA, branchId: ids.branchA },
    });

    const roleLinks = await prisma.membershipRole.findMany({
      where: { membershipId: ids.membershipA },
    });
    expect(roleLinks).toHaveLength(1);
  });

  it('rejects a second membership for the same user in the same tenant', async () => {
    await expect(
      prisma.membership.create({
        data: { tenantId: ids.tenantA, userId: ids.user },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('refuses to delete a tenant that still has branches', async () => {
    await expect(
      prisma.businessTenant.delete({ where: { id: ids.tenantA } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });
});
