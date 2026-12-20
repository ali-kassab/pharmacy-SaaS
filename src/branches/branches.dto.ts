import { BadRequestException } from '@nestjs/common';

export interface CreateBranchInput {
  name: string;
  code: string;
}

const NAME_MAX = 120;
const CODE_MAX = 32;
const CODE_PATTERN = /^[A-Z0-9-]+$/;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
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

  const rawName = body.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name === '') {
    problems.push('name is required');
  } else if (name.length > NAME_MAX) {
    problems.push(`name must be at most ${NAME_MAX} characters`);
  }

  const rawCode = body.code;
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (code === '') {
    problems.push('code is required');
  } else if (code.length > CODE_MAX) {
    problems.push(`code must be at most ${CODE_MAX} characters`);
  } else if (!CODE_PATTERN.test(code)) {
    problems.push('code may contain only letters, digits and dashes');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { name, code };
}
