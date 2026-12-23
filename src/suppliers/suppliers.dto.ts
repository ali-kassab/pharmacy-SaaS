import { BadRequestException } from '@nestjs/common';

export interface CreateSupplierInput {
  name: string;
  phone?: string;
  email?: string;
  note?: string;
}

export interface UpdateSupplierInput {
  name?: string;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
  isActive?: boolean;
}

const NAME_MAX = 160;
const PHONE_MIN = 5;
const PHONE_MAX = 32;
const EMAIL_MAX = 200;
const NOTE_MAX = 500;

/**
 * Digits, spaces and the punctuation people type around a phone number. A supplier's number may be a
 * landline, a mobile or a switchboard, and the shape differs by country, so this refuses obvious
 * rubbish without pretending to validate a numbering plan.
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

function readPhone(value: unknown, problems: string[]): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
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

function readIsActive(value: unknown, problems: string[]): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    problems.push('isActive must be true or false');
    return undefined;
  }
  return value;
}

export function parseCreateSupplier(input: unknown): CreateSupplierInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const name = readName(body.name, problems);
  const phone = readPhone(body.phone, problems);
  const email = readEmail(body.email, problems);
  const note = readNote(body.note, problems);

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const parsed: CreateSupplierInput = { name: name as string };
  if (typeof phone === 'string') {
    parsed.phone = phone;
  }
  if (typeof email === 'string') {
    parsed.email = email;
  }
  if (typeof note === 'string') {
    parsed.note = note;
  }
  return parsed;
}

export function parseUpdateSupplier(input: unknown): UpdateSupplierInput {
  const body = asRecord(input);
  const problems: string[] = [];

  const parsed: UpdateSupplierInput = {};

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

  if (body.isActive !== undefined) {
    const isActive = readIsActive(body.isActive, problems);
    if (isActive !== undefined) {
      parsed.isActive = isActive;
    }
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  if (Object.keys(parsed).length === 0) {
    throw new BadRequestException(['nothing to update: send name, phone, email, note or isActive']);
  }

  return parsed;
}
