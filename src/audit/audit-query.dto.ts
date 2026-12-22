import { BadRequestException } from '@nestjs/common';

export interface AuditQuery {
  limit: number;
}

const TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const ID_PATTERN = /^[0-9a-zA-Z:_-]{1,64}$/;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function single(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

/** The type of record whose history is being read, such as `product` or `customer`. */
export function parseEntityType(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!TYPE_PATTERN.test(text)) {
    throw new BadRequestException([
      'entityType must be lower-case letters, digits or underscores, starting with a letter',
    ]);
  }
  return text;
}

/** The id of that record. Every entity so far is a UUID, but the column is text, so this stays general. */
export function parseEntityId(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!ID_PATTERN.test(text)) {
    throw new BadRequestException(['entityId must be 1 to 64 characters without spaces']);
  }
  return text;
}

export function parseAuditQuery(input: unknown): AuditQuery {
  const query =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const problems: string[] = [];

  let limit = DEFAULT_LIMIT;
  const rawLimit = single(query.limit);
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== '') {
    const text = typeof rawLimit === 'string' ? rawLimit.trim() : String(rawLimit);
    if (!/^\d{1,4}$/.test(text) || Number(text) < 1 || Number(text) > MAX_LIMIT) {
      problems.push(`limit must be a whole number between 1 and ${MAX_LIMIT}`);
    } else {
      limit = Number(text);
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  return { limit };
}
