import {
  addDays,
  dateColumnDays,
  localDateText,
  startOfDay,
  startOfNextDay,
} from '../../src/common/zoned-time';

/**
 * The display timezone in docs/data-model.md is Africa/Cairo. Egypt runs UTC+2 in winter and UTC+3
 * in summer, so a hard-coded offset would put every summer report an hour out.
 */
describe('zoned-time', () => {
  const CAIRO = 'Africa/Cairo';

  it('reads a winter day in Cairo as UTC+2', () => {
    expect(startOfDay('2026-12-21', CAIRO).toISOString()).toBe('2026-12-20T22:00:00.000Z');
  });

  it('reads a summer day in Cairo as UTC+3', () => {
    expect(startOfDay('2026-07-15', CAIRO).toISOString()).toBe('2026-07-14T21:00:00.000Z');
  });

  it('ends a day where the next one begins', () => {
    expect(startOfNextDay('2026-12-21', CAIRO).toISOString()).toBe('2026-12-21T22:00:00.000Z');
  });

  it('rolls over a month and a year', () => {
    expect(startOfNextDay('2026-12-31', CAIRO).toISOString()).toBe('2026-12-31T22:00:00.000Z');
  });

  it('handles a leap day', () => {
    expect(startOfNextDay('2028-02-28', CAIRO).toISOString()).toBe('2028-02-28T22:00:00.000Z');
  });

  it('refuses text that is not a calendar date', () => {
    expect(() => startOfDay('21-12-2026', CAIRO)).toThrow(/Not a calendar date/);
  });

  it('names the Cairo day an instant falls on', () => {
    // 22:30 UTC on the 21st is 00:30 on the 22nd in Cairo.
    expect(localDateText(new Date('2026-12-21T22:30:00.000Z'), CAIRO)).toBe('2026-12-22');
    expect(localDateText(new Date('2026-12-21T21:30:00.000Z'), CAIRO)).toBe('2026-12-21');
  });

  it('moves a calendar date by days', () => {
    expect(addDays('2026-12-22', -29)).toBe('2026-11-23');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('refuses to move text that is not a date', () => {
    expect(() => addDays('22-12-2026', 1)).toThrow(/Not a calendar date/);
  });

  describe('dateColumnDays', () => {
    it('turns a window into whole display-timezone days', () => {
      const days = dateColumnDays(
        new Date('2026-12-29T22:00:00.000Z'),
        new Date('2026-12-30T22:00:00.000Z'),
        'Africa/Cairo',
      );

      expect(days.from.toISOString()).toBe('2026-12-30T00:00:00.000Z');
      expect(days.until.toISOString()).toBe('2026-12-30T00:00:00.000Z');
    });

    it('covers every day a longer window touches', () => {
      const days = dateColumnDays(
        new Date('2026-11-30T22:00:00.000Z'),
        new Date('2026-12-03T22:00:00.000Z'),
        'Africa/Cairo',
      );

      expect(days.from.toISOString()).toBe('2026-12-01T00:00:00.000Z');
      expect(days.until.toISOString()).toBe('2026-12-03T00:00:00.000Z');
    });
  });
});
