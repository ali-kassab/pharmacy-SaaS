import { BadRequestException } from '@nestjs/common';
import { parseCreateBranch, parseUpdateBranch } from '../../src/branches/branches.dto';

describe('parseCreateBranch', () => {
  it('trims the name and upper-cases the code', () => {
    expect(parseCreateBranch({ name: '  Main branch  ', code: ' main-1 ' })).toEqual({
      name: 'Main branch',
      code: 'MAIN-1',
    });
  });

  it('rejects a body that is not an object', () => {
    expect(() => parseCreateBranch(null)).toThrow(BadRequestException);
    expect(() => parseCreateBranch('nope')).toThrow(BadRequestException);
  });

  it('reports every problem at once rather than the first', () => {
    try {
      parseCreateBranch({ name: '', code: 'has space' });
      throw new Error('expected a rejection');
    } catch (error) {
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toEqual(
        expect.arrayContaining([
          'name is required',
          'code may contain only letters, digits and dashes',
        ]),
      );
    }
  });

  it('rejects an over-long name', () => {
    try {
      parseCreateBranch({ name: 'x'.repeat(121), code: 'A1' });
      throw new Error('expected a rejection');
    } catch (error) {
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toContain('name must be at most 120 characters');
    }
  });

  it('rejects a missing code', () => {
    try {
      parseCreateBranch({ name: 'Main' });
      throw new Error('expected a rejection');
    } catch (error) {
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toContain('code is required');
    }
  });
});

describe('parseUpdateBranch', () => {
  it('accepts a single field', () => {
    expect(parseUpdateBranch({ name: ' Renamed ' })).toEqual({ name: 'Renamed' });
  });

  it('normalises the code and accepts a status change', () => {
    expect(parseUpdateBranch({ code: ' main-2 ', status: 'INACTIVE' })).toEqual({
      code: 'MAIN-2',
      status: 'INACTIVE',
    });
  });

  it('refuses an empty body rather than silently doing nothing', () => {
    expect(() => parseUpdateBranch({})).toThrow(BadRequestException);
  });

  it('refuses a field a branch does not have', () => {
    try {
      parseUpdateBranch({ name: 'Main', tenantId: 'another-tenant' });
      throw new Error('expected a rejection');
    } catch (error) {
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toContain('tenantId is not a field of a branch');
    }
  });

  it('refuses an unknown status', () => {
    try {
      parseUpdateBranch({ status: 'CLOSED' });
      throw new Error('expected a rejection');
    } catch (error) {
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toContain('status must be one of ACTIVE, INACTIVE');
    }
  });
});
