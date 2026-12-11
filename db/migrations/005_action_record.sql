-- What an executed action created (a ticket or deploy ID), so a card redrawn later can still name it.
ALTER TABLE pending_actions ADD COLUMN record_id text;
