/**
 * When the posting queue posts (Train 19, D-222): the owner picks how many a
 * day, an hour and a timezone, and posts go out at the first hourly run from
 * that hour on, in that timezone. Pure functions, no database.
 *
 * Days and hours are read off the clock in the owner's timezone for each run
 * (Intl knows the daylight saving rules), never worked out by adding 24
 * hours, so a clock change can't move the hour, skip a day or repeat one.
 */

/** The minute of the admin Worker's hourly job. Must match wrangler.jsonc (tested). */
export const QUEUE_RUN_MINUTE = 47;

const HOUR_MS = 3_600_000;

export interface PostSchedule {
  perDay: number;
  /** 0 to 23. */
  hour: number;
  /** An IANA name, such as Europe/Berlin. */
  timezone: string;
}

const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/** A timezone by its IANA name (never a bare offset, which knows no daylight saving). */
export function isTimeZone(name: string): boolean {
  if (name.length > 64 || !ZONE_NAME.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// Making a formatter is the slow part, so the last one is kept.
let kept: { timezone: string; format: Intl.DateTimeFormat } | null = null;
function clock(timezone: string): Intl.DateTimeFormat {
  if (kept?.timezone !== timezone) {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    });
    kept = { timezone, format };
  }
  return kept.format;
}

/** The calendar day (YYYY-MM-DD) and the hour on the wall clock there. */
export function localTime(at: Date, timezone: string): { day: string; hour: number } {
  const part: Record<string, string> = {};
  for (const p of clock(timezone).formatToParts(at)) part[p.type] = p.value;
  return {
    day: `${part['year']}-${part['month']}-${part['day']}`,
    hour: Number(part['hour']),
  };
}

/** The first hourly run after `now`. */
export function nextRun(now: Date): Date {
  const t = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS + QUEUE_RUN_MINUTE * 60_000;
  return new Date(t > now.getTime() ? t : t + HOUR_MS);
}

/**
 * When each of the next `n` posts is expected, in order, if nothing is
 * skipped. `postedToday` counts what was already posted on `now`'s day there.
 */
export function expectedPosts(
  schedule: PostSchedule,
  now: Date,
  postedToday: number,
  n: number,
): Date[] {
  const { perDay, hour, timezone } = schedule;
  const out: Date[] = [];
  let run = nextRun(now);
  let day = localTime(now, timezone).day;
  let left = Math.max(0, perDay - postedToday);
  while (out.length < n) {
    const here = localTime(run, timezone);
    if (here.day !== day) {
      day = here.day;
      left = perDay;
    }
    if (here.hour >= hour) {
      for (; left > 0 && out.length < n; left--) out.push(run);
    }
    // On to about two hours before the next time it could be due, then hour by
    // hour: near enough that a clock change can't make it step over one.
    const wait = left > 0 ? hour - here.hour : 24 - here.hour + hour;
    run = new Date(run.getTime() + Math.max(1, wait - 2) * HOUR_MS);
  }
  return out;
}
