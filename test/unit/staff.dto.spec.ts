import { BadRequestException } from '@nestjs/common';
import { parseAssignStaff, parseStaffListQuery } from '../../src/staff/staff.dto';

const USER = '11111111-1111-7111-8111-111111111111';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseAssignStaff', () => {
  it('reads the member being assigned', () => {
    expect(parseAssignStaff({ userId: USER })).toEqual({ userId: USER });
  });

  it('trims the id it is given', () => {
    expect(parseAssignStaff({ userId: ` ${USER} ` }).userId).toBe(USER);
  });

  it('requires a user and refuses one that is not a UUID', () => {
    expect(messagesOf(() => parseAssignStaff({}))).toContain('userId is required');
    expect(messagesOf(() => parseAssignStaff({ userId: 'panadol' }))).toContain(
      'userId must be a UUID',
    );
    expect(messagesOf(() => parseAssignStaff([]))).toContain('body must be an object');
  });
});

describe('parseStaffListQuery', () => {
  it('leaves ended assignments out by default', () => {
    expect(parseStaffListQuery({})).toEqual({ includeEnded: false });
  });

  it('reads the flag that asks for them', () => {
    expect(parseStaffListQuery({ includeEnded: 'true' })).toEqual({ includeEnded: true });
    expect(parseStaffListQuery({ includeEnded: '1' })).toEqual({ includeEnded: true });
    expect(parseStaffListQuery({ includeEnded: 'false' })).toEqual({ includeEnded: false });
  });

  it('refuses a flag that is neither', () => {
    expect(messagesOf(() => parseStaffListQuery({ includeEnded: 'yes' }))).toContain(
      'includeEnded must be true or false',
    );
  });
});
