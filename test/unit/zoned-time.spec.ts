import { startOfDay, startOfNextDay } from '../../src/common/zoned-time';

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
});
