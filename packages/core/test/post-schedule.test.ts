/** When the posting queue posts: hours, days and clock changes (Train 19, D-222). */
import { describe, expect, it } from 'vitest';
import wranglerConfig from '../../../apps/admin/wrangler.jsonc?raw';
import {
  QUEUE_RUN_MINUTE,
  expectedPosts,
  isTimeZone,
  localTime,
  nextRun,
} from '../src/admin/post-schedule.ts';

const iso = (dates: Date[]) => dates.map((d) => d.toISOString().slice(0, 16));
const utc = (s: string) => new Date(`${s}:00Z`);

/** What the job itself would do: run every hour, post while the day has room. */
function simulate(timezone: string, hour: number, perDay: number, from: Date, n: number): Date[] {
  const out: Date[] = [];
  const perDayDone = new Map<string, number>();
  for (let t = nextRun(from); out.length < n; t = new Date(t.getTime() + 3_600_000)) {
    const here = localTime(t, timezone);
    if (here.hour < hour) continue;
    for (let done = perDayDone.get(here.day) ?? 0; done < perDay && out.length < n; done++) {
      out.push(t);
      perDayDone.set(here.day, done + 1);
    }
  }
  return out;
}

describe('expected posting times', () => {
  it('start with today while there is room, then the same hour each day', () => {
    const s = { perDay: 1, hour: 9, timezone: 'Europe/Berlin' };
    expect(iso(expectedPosts(s, utc('2027-01-04T06:00'), 0, 3))).toEqual([
      '2027-01-04T08:47',
      '2027-01-05T08:47',
      '2027-01-06T08:47',
    ]);
    // Past the hour with nothing posted yet: the next run, still today.
    expect(iso(expectedPosts(s, utc('2027-01-04T14:00'), 0, 2))).toEqual([
      '2027-01-04T14:47',
      '2027-01-05T08:47',
    ]);
    expect(iso(expectedPosts(s, utc('2027-01-04T14:00'), 1, 1))).toEqual(['2027-01-05T08:47']);
    expect(iso(expectedPosts({ ...s, perDay: 2 }, utc('2027-01-04T06:00'), 1, 3))).toEqual([
      '2027-01-04T08:47',
      '2027-01-05T08:47',
      '2027-01-05T08:47',
    ]);
  });

  it('keep the wall-clock hour through daylight saving changes', () => {
    const berlin = { perDay: 1, hour: 9, timezone: 'Europe/Berlin' };
    // Spring forward on 28 March 2027, back on 31 October.
    expect(iso(expectedPosts(berlin, utc('2027-03-27T00:00'), 0, 3))).toEqual([
      '2027-03-27T08:47',
      '2027-03-28T07:47',
      '2027-03-29T07:47',
    ]);
    expect(iso(expectedPosts(berlin, utc('2027-10-30T00:00'), 0, 3))).toEqual([
      '2027-10-30T07:47',
      '2027-10-31T08:47',
      '2027-11-01T08:47',
    ]);
    // 02:00 doesn't exist on the day the clock jumps: the first run after it.
    expect(iso(expectedPosts({ ...berlin, hour: 2 }, utc('2027-03-27T22:00'), 1, 2))).toEqual([
      '2027-03-28T01:47',
      '2027-03-29T00:47',
    ]);
    // 02:47 comes twice in autumn: one post, not two.
    expect(iso(expectedPosts({ ...berlin, hour: 2 }, utc('2027-10-30T22:00'), 0, 2))).toEqual([
      '2027-10-31T00:47',
      '2027-11-01T01:47',
    ]);
  });

  it('match an hour-by-hour run of the job for a year, in awkward timezones', () => {
    const zones = ['America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'America/Havana'];
    for (const timezone of zones) {
      for (const hour of [0, 1, 9, 23]) {
        const from = utc('2027-01-04T10:00');
        expect(
          iso(expectedPosts({ perDay: 1, hour, timezone }, from, 0, 370)),
          `${timezone} ${hour}`,
        ).toEqual(iso(simulate(timezone, hour, 1, from, 370)));
      }
    }
  });
});

it('timezones are IANA names', () => {
  for (const ok of ['UTC', 'Europe/Berlin', 'America/Argentina/Buenos_Aires'])
    expect(isTimeZone(ok), ok).toBe(true);
  for (const bad of ['', '+01:00', 'Mars/Olympus', 'Europe/Berlin; x', 'x'.repeat(80)])
    expect(isTimeZone(bad), bad).toBe(false);
});

it('the hourly run’s minute matches the admin Worker’s cron', () => {
  expect(wranglerConfig).toContain(`"${QUEUE_RUN_MINUTE} * * * *"`);
});
