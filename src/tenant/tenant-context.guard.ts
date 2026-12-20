import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import {
  DEV_USER_HEADER,
  MalformedTenantContextError,
  MissingTenantSelectionError,
  MissingUserContextError,
  TENANT_HEADER,
  TenantContext,
  TenantMembershipRequiredError,
  isUuid,
} from './tenant-context';
import { TenantPrismaService } from './tenant-prisma.service';

export interface RequestWithTenantContext extends Request {
  tenantContext?: TenantContext;
}

function singleHeader(request: Request, name: string): string | undefined {
  const value = request.headers[name];
  const candidate = Array.isArray(value) ? value[0] : value;
  if (typeof candidate !== 'string') {
    return undefined;
  }
  const trimmed = candidate.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Establishes tenant context for a request.
 *
 * The user comes from the authenticated context. While authentication is deferred it is read from
 * a development header, and the module refuses to start in production (owner decision D1, Shape A).
 * The tenant comes from the client as a selection only: it is never trusted, it is checked against
 * an active membership before anything runs.
 */
@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithTenantContext>();

    const userId = singleHeader(request, DEV_USER_HEADER);
    if (!userId) {
      throw new MissingUserContextError();
    }
    if (!isUuid(userId)) {
      throw new MalformedTenantContextError(DEV_USER_HEADER);
    }

    const tenantId = singleHeader(request, TENANT_HEADER);
    if (!tenantId) {
      throw new MissingTenantSelectionError();
    }
    if (!isUuid(tenantId)) {
      throw new MalformedTenantContextError(TENANT_HEADER);
    }

    const allowed = await this.tenantPrisma.hasActiveMembership(tenantId, userId);
    if (!allowed) {
      throw new TenantMembershipRequiredError();
    }

    request.tenantContext = { tenantId, userId };
    return true;
  }
}
