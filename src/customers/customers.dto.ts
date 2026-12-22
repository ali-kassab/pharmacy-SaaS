import { BadRequestException } from '@nestjs/common';

export interface CreateCustomerInput {
  name: string;
  phone: string;
  email?: string;
  note?: string;
}

export interface UpdateCustomerInput {
  name?: string;
  phone?: string;
  email?: string | null;
  note?: string | null;
}

const NAME_MAX = 160;
const PHONE_MIN = 5;
const PHONE_MAX = 32;
const EMAIL_MAX = 200;
const NOTE_MAX = 500;

/**
 * Digits, spaces and the punctuation people actually type around a phone number. The shape of a
 * number differs by country, so this refuses obvious rubbish without pretending to validate a
 * numbering plan.
 */
const PHONE_PATTERN = /^[0-9+()\-\s]+$/;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException(['body must be an object']);
  }
  return input as Record<string, unknown>;
}

function readName(value: unknown, problems: string[]): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push('name is required');
    return undefined;
  }
  if (text.length > NAME_MAX) {
    problems.push(`name must be at most ${NAME_MAX} characters`);
    return undefined;
  }
  return text;
}

function readPhone(value: unknown, problems: string[]): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    problems.push('phone is required');
    return undefined;
  }
  if (text.length < PHONE_MIN || text.length > PHONE_MAX) {
    problems.push(`phone must be between ${PHONE_MIN} and ${PHONE_MAX} characters`);
    return undefined;
  }
  if (!PHONE_PATTERN.test(text)) {
    problems.push('phone may contain only digits, spaces and + ( ) -');
    return undefined;
  }
  if (text.replace(/\D/g, '').length < PHONE_MIN) {
    problems.push('phone must contain at least five digits');
    return undefined;
  }
  return text;
}

function readEmail(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > EMAIL_MAX) {
    problems.push(`email must be at most ${EMAIL_MAX} characters`);
    return undefined;
  }
  if (!EMAIL_PATTERN.test(text)) {
    problems.push('email must look like an email address');
    return undefined;
  }
  return text;
}

function readNote(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') {
    return null;
  }
  if (text.length > NOTE_MAX) {
    problems.push(`note must be at most ${NOTE_MAX} characters`);
    return undefined;
  }
  return text;
}

export function parseCreateCustomer(input: unknown): CreateCustomerInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const name = readName(body.name, problems);
  const phone = readPhone(body.phone, problems);
  const email = readEmail(body.email, problems);
  const note = readNote(body.note, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateCustomerInput = { name: name as string, phone: phone as string };
  if (typeof email === 'string') {
    parsed.email = email;
  }
  if (typeof note === 'string') {
    parsed.note = note;
  }
  return parsed;
}

export function parseUpdateCustomer(input: unknown): UpdateCustomerInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const parsed: UpdateCustomerInput = {};

  if (body.name !== undefined) {
    const name = readName(body.name, problems);
    if (name !== undefined) {
      parsed.name = name;
    }
  }

  if (body.phone !== undefined) {
    const phone = readPhone(body.phone, problems);
    if (phone !== undefined) {
      parsed.phone = phone;
    }
  }

  if (body.email !== undefined) {
    const email = readEmail(body.email, problems);
    if (email !== undefined) {
      parsed.email = email;
    }
  }

  if (body.note !== undefined) {
    const note = readNote(body.note, problems);
    if (note !== undefined) {
      parsed.note = note;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  if (Object.keys(parsed).length === 0) {
    throw new BadRequestException(['nothing to update: send name, phone, email or note']);
  }

  return parsed;
}
