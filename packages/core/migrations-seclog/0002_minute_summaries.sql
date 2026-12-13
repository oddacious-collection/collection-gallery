-- Train 8 (load resilience): photos, feed pages, like checks and beacons are
-- no longer logged one by one on the public site but as one summary row per
-- visitor per minute (rule = 'minute_summary'; seclog.ts). Such a row keeps
-- the count, the worst answer (status), and these two. Ordinary rows leave
-- them at their defaults (SQLite stores no value for a default added here,
-- so existing rows cost nothing).

-- How many different photo files the summary's requests fetched (answered
-- 200, 206 or 304): the bulk-downloading detection adds these up.
ALTER TABLE log_requests ADD COLUMN files INTEGER NOT NULL DEFAULT 0;
-- How many of each kind, in plain words written by the Worker ("12 photos,
-- 3 feed pages"): never visitor text.
ALTER TABLE log_requests ADD COLUMN detail TEXT NOT NULL DEFAULT '';

-- The spike alert (rec. 7) counts the public site's errors and per-visitor
-- page-limit refusals in the last hour. Partial, so only those rows pay for
-- an index entry (D1 bills each as a written row); the alert's query repeats
-- this WHERE clause word for word so SQLite can use it.
CREATE INDEX log_requests_trouble_idx ON log_requests (at)
  WHERE worker = 'public' AND (status >= 500 OR rule = 'limit:render');
