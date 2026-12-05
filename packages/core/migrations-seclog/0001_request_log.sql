-- The security log's every-request tier (D-98, D-106 (2), M7 step 2), in its
-- own database (`cg-seclog-<env>`, binding SECLOG), apart from the content:
-- written by the public and admin Workers, read only by the admin Worker,
-- never backed up or exported, requests deleted after 90 days and findings
-- after 12 months by the admin's daily job. Holds IP addresses: admin-only.
--
-- Written by hand, not by drizzle-kit: the tables are few and the writer
-- uses plain prepared statements.

-- Each distinct user-agent text once; requests point at it (the same few
-- strings repeat, so this keeps rows small). Deleted once no request uses it.
CREATE TABLE log_user_agents (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL UNIQUE
);

-- Each network (ASN) once, with its owner's name as Cloudflare gave it.
CREATE TABLE log_networks (
  asn INTEGER PRIMARY KEY,
  org TEXT NOT NULL DEFAULT ''
);

-- One row per request a Worker handled (static files never reach a Worker),
-- or, past a visitor's logging allowance, one summary row a minute standing
-- for `count` requests (rule = 'log_overflow').
CREATE TABLE log_requests (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  worker TEXT NOT NULL CHECK (worker IN ('public', 'admin')),
  ip TEXT NOT NULL,
  -- IPv4 as it is; IPv6 by its /64 network (D-103's visitor).
  visitor TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  asn INTEGER,
  method TEXT NOT NULL,
  host TEXT NOT NULL,
  -- The path only: never the query string (search words have their own table).
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  -- Which rule refused it, if any (method, hotlink, limit:search, access_*, ...).
  rule TEXT NOT NULL DEFAULT '',
  ua_id INTEGER REFERENCES log_user_agents (id),
  referrer_host TEXT NOT NULL DEFAULT '',
  -- The verified Access identity, on the admin only.
  identity TEXT NOT NULL DEFAULT '',
  ray_id TEXT NOT NULL DEFAULT '',
  -- Cloudflare's verified-bot category, when it gives one.
  bot TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 1
);
-- Every index costs a written row per request (D1 bills index writes), so
-- only these: by time (detections, purge) and by visitor (one visitor's history).
CREATE INDEX log_requests_at_idx ON log_requests (at);
CREATE INDEX log_requests_visitor_idx ON log_requests (visitor, at);
-- Detection (a): where the owner has used the admin from. Partial, so public
-- requests don't pay for it.
CREATE INDEX log_requests_admin_place_idx ON log_requests (country, asn)
  WHERE worker = 'admin' AND identity != '';

-- What the detections found (alert only; nothing is blocked). Security events
-- in D-98's sense: kept 12 months. `dedupe_key` makes each finding once only, so a
-- rerun of the same window adds nothing.
CREATE TABLE log_findings (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  visitor TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  asn INTEGER,
  -- The window the finding covers.
  since TEXT NOT NULL,
  until TEXT NOT NULL,
  -- How many requests or events it counted.
  count INTEGER NOT NULL DEFAULT 0,
  -- Plain words for the owner (may quote paths a visitor chose: shown as text only).
  detail TEXT NOT NULL DEFAULT '',
  -- When the owner was emailed about it (immediately, or in the daily digest).
  notified_at TEXT,
  UNIQUE (kind, dedupe_key)
);
CREATE INDEX log_findings_at_idx ON log_findings (at);
CREATE INDEX log_findings_unnotified_idx ON log_findings (notified_at) WHERE notified_at IS NULL;
