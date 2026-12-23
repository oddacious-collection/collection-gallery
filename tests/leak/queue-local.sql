-- Train 19 (D-222): the sentinel draft waits in the posting queue, approved and
-- next in line, and a post is on record for it. It is still a draft: neither it
-- nor the queue may show anywhere. It has a photo and a category, so nothing
-- but the queue holds it back.
--
-- LOCAL only, after sentinels.sql: on staging the hourly job really runs, and
-- would post it. Removed by cleanup-local.sql.
INSERT OR IGNORE INTO post_queue (item_id, position, approved_by, approved_at) VALUES
  ('01SENTD0000000000000000001', 1, 'SENTINEL-SQL-QUEUE-APPROVER@example.invalid', '1901-02-03T04:05:06.000Z');
INSERT OR IGNORE INTO post_queue_posts (day, slot, item_id, posted_at) VALUES
  ('1901-02-03', 1, '01SENTD0000000000000000001', '1901-02-03T04:05:06.000Z');
