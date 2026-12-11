-- One trace per request, one span per model call, tool call and verification.
-- The MCP role gets no access: the model must not be able to read other people's questions.
CREATE TABLE traces (
  id                text PRIMARY KEY,
  source            text NOT NULL,
  user_id           text NOT NULL,
  channel           text,
  thread_ts         text,
  question          text NOT NULL,
  status            text NOT NULL DEFAULT 'running',
  error             text,
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  first_status_ms   int,
  duration_ms       int,
  model             text NOT NULL,
  prompt_hash       text NOT NULL,
  input_tokens      int NOT NULL DEFAULT 0,
  output_tokens     int NOT NULL DEFAULT 0,
  cache_read_tokens int NOT NULL DEFAULT 0,
  cost_usd          double precision,
  steps             int NOT NULL DEFAULT 0,
  answer            text,
  verdict           jsonb,
  citations         jsonb
);
CREATE INDEX traces_started ON traces (started_at DESC);

CREATE TABLE spans (
  trace_id      text NOT NULL REFERENCES traces ON DELETE CASCADE,
  seq           int NOT NULL,
  type          text NOT NULL CHECK (type IN ('model', 'tool', 'verify')),
  name          text NOT NULL,
  args          jsonb,
  result        text,
  result_size   int,
  latency_ms    int NOT NULL,
  input_tokens  int,
  output_tokens int,
  cost_usd      double precision,
  error_code    text,
  is_retry      boolean NOT NULL DEFAULT false,
  started_at    timestamptz NOT NULL,
  PRIMARY KEY (trace_id, seq)
);

GRANT SELECT, INSERT, UPDATE ON traces TO copilot_app;
GRANT SELECT, INSERT ON spans TO copilot_app;
