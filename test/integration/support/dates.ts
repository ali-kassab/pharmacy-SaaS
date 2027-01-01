import { DISPLAY_TIME_ZONE } from '../../../src/common/date-window';
import { localDateText } from '../../../src/common/zoned-time';

/**
 * Today, in the time zone the application calls today.
 *
 * A test that needs the current date must ask the same way the application does. `new Date().toISOString()` is UTC, so
 * between midnight and two in the morning in Cairo it names yesterday, and a suite that compares it against a day the
 * application computed fails for two hours a day and passes the rest of the time.
 */
export function today(): string {
  return localDateText(new Date(), DISPLAY_TIME_ZONE);
}
