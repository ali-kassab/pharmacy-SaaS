/* eslint-disable @typescript-eslint/no-require-imports */
// Creates a throwaway tenant, user, membership and branch so the running API can be exercised end to end.
const { PrismaClient } = require('@prisma/client');
const { randomUUID } = require('node:crypto');

(async () => {
  const prisma = new PrismaClient({
    datasourceUrl: process.env.DATABASE_URL,
  });
  const suffix = randomUUID().slice(0, 6);

  const tenant = await prisma.businessTenant.create({
    data: { name: `Smoke ${suffix}`, slug: `smoke-${suffix}` },
  });
  const user = await prisma.user.create({
    data: { email: `smoke-${suffix}@example.test`, fullName: 'Smoke Tester' },
  });
  await prisma.membership.create({
    data: { tenantId: tenant.id, userId: user.id, status: 'ACTIVE' },
  });
  const branch = await prisma.branch.create({
    data: { tenantId: tenant.id, name: 'Main', code: 'MAIN' },
  });

  console.log(
    JSON.stringify({
      tenantId: tenant.id,
      userId: user.id,
      branchId: branch.id,
    }),
  );
  await prisma.$disconnect();
})();
