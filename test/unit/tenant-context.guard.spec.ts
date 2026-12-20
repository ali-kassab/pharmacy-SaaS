import { ExecutionContext } from '@nestjs/common';
import {
  MalformedTenantContextError,
  MissingTenantSelectionError,
  MissingUserContextError,
  TenantMembershipRequiredError,
} from '../../src/tenant/tenant-context';
import {
  RequestWithTenantContext,
  TenantContextGuard,
} from '../../src/tenant/tenant-context.guard';
import { TenantPrismaService } from '../../src/tenant/tenant-prisma.service';

const USER = '11111111-1111-7111-8111-111111111111';
const TENANT = '22222222-2222-7222-8222-222222222222';

function contextWith(headers: Record<string, string>): {
  context: ExecutionContext;
  request: RequestWithTenantContext;
} {
  const request = { headers } as unknown as RequestWithTenantContext;
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

function tenantPrisma(allowed: boolean): TenantPrismaService {
  return {
    hasActiveMembership: jest.fn().mockResolvedValue(allowed),
  } as unknown as TenantPrismaService;
}

describe('TenantContextGuard', () => {
  it('rejects a request with no authenticated user', async () => {
    const guard = new TenantContextGuard(tenantPrisma(true));
    const { context } = contextWith({ 'x-tenant-id': TENANT });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(MissingUserContextError);
  });

  it('rejects a request that names no tenant, rather than falling back to a default', async () => {
    const guard = new TenantContextGuard(tenantPrisma(true));
    const { context } = contextWith({ 'x-dev-user-id': USER });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(MissingTenantSelectionError);
  });

  it('rejects a malformed identifier', async () => {
    const guard = new TenantContextGuard(tenantPrisma(true));
    const { context } = contextWith({ 'x-dev-user-id': 'not-a-uuid', 'x-tenant-id': TENANT });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(MalformedTenantContextError);
  });

  it('rejects a tenant the user is not an active member of', async () => {
    const guard = new TenantContextGuard(tenantPrisma(false));
    const { context } = contextWith({ 'x-dev-user-id': USER, 'x-tenant-id': TENANT });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(TenantMembershipRequiredError);
  });

  it('attaches the context when the membership check passes', async () => {
    const service = tenantPrisma(true);
    const guard = new TenantContextGuard(service);
    const { context, request } = contextWith({ 'x-dev-user-id': USER, 'x-tenant-id': TENANT });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(service.hasActiveMembership).toHaveBeenCalledWith(TENANT, USER);
    expect(request.tenantContext).toEqual({ tenantId: TENANT, userId: USER });
  });

  it('ignores a tenant supplied twice in the headers', async () => {
    const guard = new TenantContextGuard(tenantPrisma(true));
    const request = {
      headers: { 'x-dev-user-id': USER, 'x-tenant-id': [TENANT, TENANT] },
    } as unknown as RequestWithTenantContext;
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.tenantContext?.tenantId).toBe(TENANT);
  });
});
