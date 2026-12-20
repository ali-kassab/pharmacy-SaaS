import { BadRequestException } from '@nestjs/common';
import { parseCreateBranch } from '../../src/branches/branches.dto';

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
