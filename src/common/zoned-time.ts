/**
 * Local day boundaries in a named timezone, without a date library.
 *
 * docs/data-model.md records the policy: timestamps are stored in UTC, and display time is a single
 * documented constant, `Africa/Cairo`. A report that asks for "21 December" therefore means the
 * Cairo day, which is not the UTC day: a sale at 00:30 in Cairo belongs to that day and is still
 * 22:30 UTC on the day before.
 *
 * Egypt moves between UTC+2 and UTC+3 with daylight saving, so the offset is read from the runtime's
 * timezone database at the instant in question rather than hard-coded.
 */

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function offsetMinutesAt(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  const value = (type: string): number => {
    const part = parts.find((candidate) => candidate.type === type);
    return part ? Number(part.value) : 0;
  };

  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour') % 24,
    value('minute'),
    value('second'),
  );

  return (asUtc - instant.getTime()) / 60000;
}

/** The instant at which the named calendar day starts in the given timezone. */
export function startOfDay(dateText: string, timeZone: string): Date {
  const match = DAY_PATTERN.exec(dateText);
  if (!match) {
    throw new Error(`Not a calendar date: ${dateText}`);
  }

  const [, year, month, day] = match;
  const midnightUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), 0, 0, 0, 0);

  // Two passes: the first offset can land on the other side of a daylight saving change, and the
  // second pass reads the offset at the instant that first pass produced.
  const firstGuess = new Date(
    midnightUtc - offsetMinutesAt(new Date(midnightUtc), timeZone) * 60000,
  );
  const corrected = new Date(midnightUtc - offsetMinutesAt(firstGuess, timeZone) * 60000);

  return corrected;
}

/** The calendar day an instant falls on, in the given timezone, as `YYYY-MM-DD`. */
export function localDateText(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);

  const value = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

/** Moves a `YYYY-MM-DD` calendar date by a number of days, with no timezone involved. */
export function addDays(dateText: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!match) {
    throw new Error(`Not a calendar date: ${dateText}`);
  }
  const [, year, month, day] = match;
  const moved = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + days));
  return moved.toISOString().slice(0, 10);
}

/** The instant at which the named calendar day ends in the given timezone, as an exclusive bound. */
export function startOfNextDay(dateText: string, timeZone: string): Date {
  const match = DAY_PATTERN.exec(dateText);
  if (!match) {
    throw new Error(`Not a calendar date: ${dateText}`);
  }

  const [, year, month, day] = match;
  const next = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + 1, 0, 0, 0, 0));
  const nextText = next.toISOString().slice(0, 10);

  return startOfDay(nextText, timeZone);
}

/**
 * The whole calendar days a window covers, for comparing against a `DATE` column.
 *
 * A `DATE` column holds a day, not an instant, so comparing it with an instant makes PostgreSQL cast one side and the
 * window silently shifts by a day: an expense typed this morning falls out of today's close. Every query against a
 * `DATE` column goes through this, so the mistake is made once rather than once per query.
 *
 * Both bounds are UTC midnight of the display-timezone day, inclusive at both ends, which is what Prisma sends for a
 * `DATE` column.
 */
export function dateColumnDays(
  from: Date,
  until: Date,
  timeZone: string,
): { from: Date; until: Date } {
  const firstDay = localDateText(from, timeZone);
  const lastDay = localDateText(new Date(until.getTime() - 1), timeZone);
  return {
    from: new Date(`${firstDay}T00:00:00.000Z`),
    until: new Date(`${lastDay}T00:00:00.000Z`),
  };
}
