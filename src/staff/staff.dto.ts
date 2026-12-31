import { BadRequestException } from '@nestjs/common';

/** Assigning one member of the pharmacy to one branch. */
export interface AssignStaffInput {
  userId: string;
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Reads the body of a staff assignment. The user is named by id and nothing else: the name, the email and the role
 * are the member's, and this route only says which branch they work at.
 */
export function parseAssignStaff(input: unknown): AssignStaffInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  const body = input as Record<string, unknown>;

  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  if (userId === '') {
    throw new BadRequestException(['userId is required']);
  }
  if (!UUID_PATTERN.test(userId)) {
    throw new BadRequestException(['userId must be a UUID']);
  }

  return { userId };
}

/** Whether the staff list includes people who have stopped working at the branch. */
export interface StaffListQuery {
  includeEnded: boolean;
}

/**
 * Reads the query of the staff list. Ended assignments are left out by default, because the question the list answers
 * is who works here now; the history is one flag away.
 */
export function parseStaffListQuery(input: unknown): StaffListQuery {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['query must be an object']);
  }
  const query = input as Record<string, unknown>;

  const raw = query.includeEnded;
  if (raw === undefined || raw === null || raw === '') {
    return { includeEnded: false };
  }
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : String(raw);
  if (text === 'true' || text === '1') {
    return { includeEnded: true };
  }
  if (text === 'false' || text === '0') {
    return { includeEnded: false };
  }
  throw new BadRequestException(['includeEnded must be true or false']);
}
