-- D-124: whether Cloudflare vouched for an answer's sender (null: never checked).
ALTER TABLE `message_replies` ADD `sender_verified` integer;