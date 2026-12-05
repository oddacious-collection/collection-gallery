-- M6 step 4 (ANL-03): the day's random like secret, deleted with its hashes
-- after 48 hours; never exported (backup/export.ts NOT_EXPORTED).
CREATE TABLE `like_secrets` (
	`date` text PRIMARY KEY NOT NULL,
	`secret` text NOT NULL
);
