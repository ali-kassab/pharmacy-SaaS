import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';

/** Development stand-in for the authenticated user. Removed when real authentication lands. */
export const DEV_USER_HEADER = 'x-dev-user-id';
/** The pharmacy the client is asking for. A claim, never authority. */
export const TENANT_HEADER = 'x-tenant-id';

export interface TenantContext {
  tenantId: string;
  userId: string;
}

/** Condition 2: no context, no request. There is no default tenant and no single-tenant mode. */
export class MissingUserContextError extends UnauthorizedException {
  constructor() {
    super('No authenticated user context on this request');
  }
}

export class MissingTenantSelectionError extends BadRequestException {
  constructor() {
    super(`No tenant selected: send ${TENANT_HEADER}`);
  }
}

/** Condition 3: the user must be an active member of the pharmacy they named. */
export class TenantMembershipRequiredError extends ForbiddenException {
  constructor() {
    super('The authenticated user is not an active member of the requested tenant');
  }
}

export class MalformedTenantContextError extends BadRequestException {
  constructor(field: string) {
    super(`${field} must be a UUID`);
  }
}

export function isUuid(value: string): boolean {
  if (value.length !== 36) {
    return false;
  }
  const hex = '0123456789abcdefABCDEF';
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      if (character !== '-') {
        return false;
      }
      continue;
    }
    if (!hex.includes(character)) {
      return false;
    }
  }
  return true;
}
