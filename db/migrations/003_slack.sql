-- Slack redelivers events, so each one is recorded and handled once.
CREATE TABLE processed_events (
  event_id    text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- What was asked and answered in a thread, so a follow-up has context
-- without asking Slack for history scopes.
CREATE TABLE thread_turns (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel   text NOT NULL,
  thread_ts text NOT NULL,
  question  text NOT NULL,
  answer    text NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX thread_turns_thread ON thread_turns (channel, thread_ts, id);

GRANT SELECT, INSERT, DELETE ON processed_events TO copilot_app;
GRANT SELECT, INSERT ON thread_turns TO copilot_app;
