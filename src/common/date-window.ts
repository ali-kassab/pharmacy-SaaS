import { BadRequestException } from '@nestjs/common';
import { startOfDay, startOfNextDay } from './zoned-time';

/** The display timezone recorded in docs/data-model.md. */
export const DISPLAY_TIME_ZONE = 'Africa/Cairo';

export interface DateWindow {
  /** Inclusive lower bound, absent when the caller set none. */
  from?: Date;
  /** Exclusive upper bound, absent when the caller set none. */
  until?: Date;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

interface Bound {
  /** The instant the bound names. */
  instant: Date;
  /** True when the caller gave a calendar day rather than an instant. */
  wholeDay: boolean;
  /** The calendar day, when one was given. */
  dateText?: string;
}

export function singleValue(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

export function asQuery(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
}

function readBound(value: unknown, field: string, problems: string[]): Bound | undefined {
  const raw = singleValue(value);
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'string') {
    problems.push(`${field} must be a date (YYYY-MM-DD) or an ISO 8601 timestamp`);
    return undefined;
  }

  const text = raw.trim();
  if (DAY_PATTERN.test(text)) {
    const parsed = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
      problems.push(`${field} must be a real calendar date`);
      return undefined;
    }
    return { instant: startOfDay(text, DISPLAY_TIME_ZONE), wholeDay: true, dateText: text };
  }

  if (INSTANT_PATTERN.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
      problems.push(`${field} must be a real timestamp`);
      return undefined;
    }
    return { instant: parsed, wholeDay: false };
  }

  problems.push(
    `${field} must be a date (YYYY-MM-DD, read as a ${DISPLAY_TIME_ZONE} day) or an ISO 8601 timestamp with an offset`,
  );
  return undefined;
}

/**
 * Reads a `from`/`to` window.
 *
 * A plain date means the whole local day, so `to=2026-12-21` includes a record at 23:59 Cairo time.
 * A full timestamp is taken exactly, and `to` includes the instant itself: the stored timestamps carry
 * milliseconds, so the exclusive bound is one millisecond past it.
 */
export function parseDateWindow(input: unknown): DateWindow {
  const query = asQuery(input);
  const problems: string[] = [];

  const from = readBound(query.from, 'from', problems);
  const to = readBound(query.to, 'to', problems);

  if (from && to && from.instant.getTime() > to.instant.getTime()) {
    problems.push('from must not be later than to');
  }

  if (problems.length > 0) {
    throw new BadRequestException(problems);
  }

  const window: DateWindow = {};
  if (from) {
    window.from = from.instant;
  }
  if (to) {
    window.until =
      to.wholeDay && to.dateText !== undefined
        ? startOfNextDay(to.dateText, DISPLAY_TIME_ZONE)
        : new Date(to.instant.getTime() + 1);
  }
  return window;
}

/** Reads a page size, defaulting when absent and refusing anything outside the range. */
export function parseLimit(
  value: unknown,
  defaultValue: number,
  maxValue: number,
  problems: string[],
): number {
  const raw = singleValue(value);
  if (raw === undefined || raw === null || raw === '') {
    return defaultValue;
  }
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^\d{1,4}$/.test(text) || Number(text) < 1 || Number(text) > maxValue) {
    problems.push(`limit must be a whole number between 1 and ${maxValue}`);
    return defaultValue;
  }
  return Number(text);
}
