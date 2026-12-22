import { BadRequestException } from '@nestjs/common';
import { parseCreateCustomer, parseUpdateCustomer } from '../../src/customers/customers.dto';

function messagesOf(fn: () => unknown): string[] {
  try {
    fn();
    throw new Error('expected a rejection');
  } catch (error) {
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
}

describe('parseCreateCustomer', () => {
  it('accepts a name and a phone', () => {
    expect(parseCreateCustomer({ name: 'Mona Hassan', phone: '+20 101 004 4102' })).toEqual({
      name: 'Mona Hassan',
      phone: '+20 101 004 4102',
    });
  });

  it('trims the values and keeps an optional email and note', () => {
    expect(
      parseCreateCustomer({
        name: '  Mona  ',
        phone: ' 0101 004 4102 ',
        email: ' mona@example.test ',
        note: ' prefers evening delivery ',
      }),
    ).toEqual({
      name: 'Mona',
      phone: '0101 004 4102',
      email: 'mona@example.test',
      note: 'prefers evening delivery',
    });
  });

  it('refuses a customer with no name or phone', () => {
    const messages = messagesOf(() => parseCreateCustomer({}));
    expect(messages).toContain('name is required');
    expect(messages).toContain('phone is required');
  });

  it('refuses a phone that is letters', () => {
    expect(messagesOf(() => parseCreateCustomer({ name: 'A', phone: 'call me' }))).toContain(
      'phone may contain only digits, spaces and + ( ) -',
    );
  });

  it('refuses a phone with too few digits', () => {
    expect(messagesOf(() => parseCreateCustomer({ name: 'A', phone: '1-2-3' }))).toContain(
      'phone must contain at least five digits',
    );
  });

  it('refuses an email that is not one', () => {
    expect(
      messagesOf(() => parseCreateCustomer({ name: 'A', phone: '01010044102', email: 'nope' })),
    ).toContain('email must look like an email address');
  });

  it('refuses a note longer than the limit', () => {
    expect(
      messagesOf(() =>
        parseCreateCustomer({ name: 'A', phone: '01010044102', note: 'x'.repeat(501) }),
      ),
    ).toContain('note must be at most 500 characters');
  });
});

describe('parseUpdateCustomer', () => {
  it('accepts a single field', () => {
    expect(parseUpdateCustomer({ name: 'Mona H' })).toEqual({ name: 'Mona H' });
  });

  it('clears an email or a note with null or an empty string', () => {
    expect(parseUpdateCustomer({ email: null })).toEqual({ email: null });
    expect(parseUpdateCustomer({ note: '' })).toEqual({ note: null });
  });

  it('refuses a body with nothing to change', () => {
    expect(messagesOf(() => parseUpdateCustomer({}))).toContain(
      'nothing to update: send name, phone, email or note',
    );
  });

  it('refuses a bad phone on update', () => {
    expect(messagesOf(() => parseUpdateCustomer({ phone: 'call 1234' }))).toContain(
      'phone may contain only digits, spaces and + ( ) -',
    );
  });
});
