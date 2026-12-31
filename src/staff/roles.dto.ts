import { BadRequestException } from '@nestjs/common';

/** A role in this pharmacy: a name, and what it is for. */
export interface CreateRoleInput {
  name: string;
  description?: string;
}

/** The role being given to, or taken from, a member. */
export interface RoleRefInput {
  roleId: string;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 200;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

/**
 * Reads a role. The name is the pharmacy's own word for the job, so it is free text rather than a fixed list: what a
 * pharmacy calls its staff is not something this API should decide. It is trimmed and its internal spacing collapsed,
 * because two roles that differ only in spacing are one role typed twice.
 */
export function parseCreateRole(input: unknown): CreateRoleInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const rawName = typeof body.name === 'string' ? body.name : '';
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (name === '') {
    problems.push('name is required');
  } else if (name.length > MAX_NAME) {
    problems.push(`name must be at most ${MAX_NAME} characters`);
  }

  const rawDescription = typeof body.description === 'string' ? body.description.trim() : '';
  if (rawDescription.length > MAX_DESCRIPTION) {
    problems.push(`description must be at most ${MAX_DESCRIPTION} characters`);
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return rawDescription === '' ? { name } : { name, description: rawDescription };
}

export function parseRoleRef(input: unknown): RoleRefInput {
  const body = asRecord(input);

  const roleId = typeof body.roleId === 'string' ? body.roleId.trim() : '';
  if (roleId === '') {
    throw new BadRequestException(['roleId is required']);
  }
  if (!UUID_PATTERN.test(roleId)) {
    throw new BadRequestException(['roleId must be a UUID']);
  }

  return { roleId };
}
