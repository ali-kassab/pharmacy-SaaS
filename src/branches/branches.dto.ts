import { BadRequestException } from '@nestjs/common';

export interface CreateBranchInput {
  name: string;
  code: string;
}

export type BranchStatusInput = 'ACTIVE' | 'INACTIVE';

export interface UpdateBranchInput {
  name?: string;
  code?: string;
  status?: BranchStatusInput;
}

const NAME_MAX = 120;
const CODE_MAX = 32;
const CODE_PATTERN = /^[A-Z0-9-]+$/;
const STATUSES: readonly BranchStatusInput[] = ['ACTIVE', 'INACTIVE'];

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readName(value: unknown, problems: string[]): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const name = typeof value === 'string' ? value.trim() : '';
  if (name === '') {
    problems.push('name is required');
    return undefined;
  }
  if (name.length > NAME_MAX) {
    problems.push(`name must be at most ${NAME_MAX} characters`);
    return undefined;
  }
  return name;
}

function readCode(value: unknown, problems: string[]): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (code === '') {
    problems.push('code is required');
    return undefined;
  }
  if (code.length > CODE_MAX) {
    problems.push(`code must be at most ${CODE_MAX} characters`);
    return undefined;
  }
  if (!CODE_PATTERN.test(code)) {
    problems.push('code may contain only letters, digits and dashes');
    return undefined;
  }
  return code;
}

/**
 * Hand-written validation, deliberately.
 *
 * Nest's usual route is class-validator through a ValidationPipe, but that is a dependency the
 * owner has not approved, and section 15 makes an unapproved dependency a stop. The rules here are
 * the ones the schema can enforce plus the two a pharmacy would expect: a name someone can read and
 * a short code someone can type.
 */
export function parseCreateBranch(input: unknown): CreateBranchInput {
  const body = asRecord(input);
  const problems: string[] = [];

  if (body.name === undefined) {
    problems.push('name is required');
  }
  if (body.code === undefined) {
    problems.push('code is required');
  }

  const name = readName(body.name, problems);
  const code = readCode(body.code, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { name: name as string, code: code as string };
}

/**
 * A partial update. At least one known field must be present, and an unknown field is refused
 * rather than ignored: silently dropping a field the caller sent is how a rename quietly does
 * nothing.
 */
export function parseUpdateBranch(input: unknown): UpdateBranchInput {
  const body = asRecord(input);
  const problems: string[] = [];
  const allowed = ['name', 'code', 'status'];

  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      problems.push(`${key} is not a field of a branch`);
    }
  }

  const name = readName(body.name, problems);
  const code = readCode(body.code, problems);

  let status: BranchStatusInput | undefined;
  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !STATUSES.includes(body.status as BranchStatusInput)) {
      problems.push(`status must be one of ${STATUSES.join(', ')}`);
    } else {
      status = body.status as BranchStatusInput;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const update: UpdateBranchInput = {};
  if (name !== undefined) {
    update.name = name;
  }
  if (code !== undefined) {
    update.code = code;
  }
  if (status !== undefined) {
    update.status = status;
  }

  if (Object.keys(update).length === 0) {
    throw new BadRequestException(['provide at least one of name, code or status']);
  }

  return update;
}
