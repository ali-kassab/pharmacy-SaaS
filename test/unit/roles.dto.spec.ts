import { BadRequestException } from '@nestjs/common';
import { parseCreateRole, parseRoleRef } from '../../src/staff/roles.dto';

const ROLE = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateRole', () => {
  it('keeps a name and an optional description', () => {
    expect(parseCreateRole({ name: 'Cashier' })).toEqual({ name: 'Cashier' });
    expect(parseCreateRole({ name: 'Cashier', description: 'Works the counter' })).toEqual({
      name: 'Cashier',
      description: 'Works the counter',
    });
  });

  it('trims the name and collapses its spacing, because two roles that differ in spacing are one role', () => {
    expect(parseCreateRole({ name: '  Store   keeper ' }).name).toBe('Store keeper');
  });

  it('refuses an empty name and one that is too long', () => {
    expect(messagesOf(() => parseCreateRole({ name: '   ' }))).toContain('name is required');
    expect(messagesOf(() => parseCreateRole({ name: 'x'.repeat(61) }))).toContain(
      'name must be at most 60 characters',
    );
    expect(messagesOf(() => parseCreateRole([]))).toContain('body must be an object');
  });
});

describe('parseRoleRef', () => {
  it('reads the role being named', () => {
    expect(parseRoleRef({ roleId: ROLE })).toEqual({ roleId: ROLE });
  });

  it('requires a role and refuses one that is not a UUID', () => {
    expect(messagesOf(() => parseRoleRef({}))).toContain('roleId is required');
    expect(messagesOf(() => parseRoleRef({ roleId: 'cashier' }))).toContain(
      'roleId must be a UUID',
    );
  });
});
