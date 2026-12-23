import { BadRequestException } from '@nestjs/common';
import { parseCreateSupplier, parseUpdateSupplier } from '../../src/suppliers/suppliers.dto';

function messages(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    const response = (error as BadRequestException).getResponse() as { message: string[] };
    return response.message;
  }
  throw new Error('expected the parser to refuse the input');
}

describe('supplier validation', () => {
  it('accepts a name alone', () => {
    expect(parseCreateSupplier({ name: '  Nile Medical  ' })).toEqual({ name: 'Nile Medical' });
  });

  it('accepts contact details and keeps them trimmed', () => {
    expect(
      parseCreateSupplier({
        name: 'Nile Medical',
        phone: ' +20 2 2345 6789 ',
        email: ' sales@nilemedical.example ',
        note: ' delivers on Tuesdays ',
      }),
    ).toEqual({
      name: 'Nile Medical',
      phone: '+20 2 2345 6789',
      email: 'sales@nilemedical.example',
      note: 'delivers on Tuesdays',
    });
  });

  it('treats an empty phone, email or note as absent', () => {
    expect(parseCreateSupplier({ name: 'Nile', phone: '', email: '', note: '' })).toEqual({
      name: 'Nile',
    });
  });

  it('refuses a missing name', () => {
    expect(messages(() => parseCreateSupplier({}))).toContain('name is required');
    expect(messages(() => parseCreateSupplier({ name: '   ' }))).toContain('name is required');
  });

  it('refuses a name longer than the column', () => {
    expect(messages(() => parseCreateSupplier({ name: 'x'.repeat(161) }))).toContain(
      'name must be at most 160 characters',
    );
  });

  it('refuses a phone with letters and a phone that is too short', () => {
    expect(messages(() => parseCreateSupplier({ name: 'Nile', phone: 'call me' }))).toContain(
      'phone may contain only digits, spaces and + ( ) -',
    );
    expect(messages(() => parseCreateSupplier({ name: 'Nile', phone: '12' }))).toContain(
      'phone must be between 5 and 32 characters',
    );
  });

  it('refuses an email that is not an address', () => {
    expect(messages(() => parseCreateSupplier({ name: 'Nile', email: 'nile' }))).toContain(
      'email must look like an email address',
    );
  });

  it('reports every problem at once', () => {
    const found = messages(() => parseCreateSupplier({ name: '', phone: 'x', email: 'y' }));
    expect(found).toHaveLength(3);
  });

  it('refuses a body that is not an object', () => {
    expect(messages(() => parseCreateSupplier([]))).toContain('body must be an object');
    expect(messages(() => parseCreateSupplier(null))).toContain('body must be an object');
  });

  it('clears a contact field on update when it is sent as null', () => {
    expect(parseUpdateSupplier({ phone: null, email: null, note: null })).toEqual({
      phone: null,
      email: null,
      note: null,
    });
  });

  it('switches a supplier off and on', () => {
    expect(parseUpdateSupplier({ isActive: false })).toEqual({ isActive: false });
    expect(messages(() => parseUpdateSupplier({ isActive: 'no' }))).toContain(
      'isActive must be true or false',
    );
  });

  it('refuses an update with nothing in it', () => {
    expect(messages(() => parseUpdateSupplier({}))).toContain(
      'nothing to update: send name, phone, email, note or isActive',
    );
  });
});
