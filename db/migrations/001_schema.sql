-- Synthetic incident data -------------------------------------------------

CREATE TABLE services (
  name        text PRIMARY KEY,
  description text NOT NULL,
  owner_team  text NOT NULL,
  depends_on  text[] NOT NULL DEFAULT '{}'
);

CREATE SEQUENCE rollback_deploy_seq START 2001; -- dep-2001 and up were created by approvals

CREATE TABLE deploys (
  id          text PRIMARY KEY,
  service     text NOT NULL REFERENCES services,
  version     text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('code', 'config', 'rollback')),
  deployed_at timestamptz NOT NULL,
  author      text NOT NULL,
  summary     text NOT NULL
);
CREATE INDEX deploys_service_time ON deploys (service, deployed_at DESC);

CREATE TABLE metrics (
  service text NOT NULL REFERENCES services,
  metric  text NOT NULL,
  ts      timestamptz NOT NULL,
  value   double precision NOT NULL,
  PRIMARY KEY (service, metric, ts) -- doubles as the range-query index
);

CREATE TABLE incidents (
  id          text PRIMARY KEY,
  service     text NOT NULL REFERENCES services,
  severity    text NOT NULL,
  status      text NOT NULL,
  title       text NOT NULL,
  summary     text NOT NULL,
  started_at  timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE TABLE incident_events (
  incident_id text NOT NULL REFERENCES incidents ON DELETE CASCADE,
  at          timestamptz NOT NULL,
  note        text NOT NULL
);

CREATE TABLE runbooks (
  id      text PRIMARY KEY,
  title   text NOT NULL,
  service text REFERENCES services
);

CREATE TABLE runbook_sections (
  id         text PRIMARY KEY,
  runbook_id text NOT NULL REFERENCES runbooks ON DELETE CASCADE,
  position   int NOT NULL,
  heading    text NOT NULL,
  body       text NOT NULL,
  search     tsvector GENERATED ALWAYS AS
             (setweight(to_tsvector('english', heading), 'A') || to_tsvector('english', body)) STORED
);
CREATE INDEX runbook_sections_search ON runbook_sections USING gin (search);

CREATE SEQUENCE ticket_seq START 5001;

CREATE TABLE tickets (
  id          text PRIMARY KEY DEFAULT 'TKT-' || nextval('ticket_seq'),
  service     text NOT NULL REFERENCES services,
  title       text NOT NULL,
  description text NOT NULL,
  severity    text NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  action_id   text NOT NULL UNIQUE
);

-- Operational tables -------------------------------------------------------

CREATE TABLE pending_actions (
  id              text PRIMARY KEY DEFAULT 'act_' || left(replace(gen_random_uuid()::text, '-', ''), 12),
  action_type     text NOT NULL CHECK (action_type IN ('create_ticket', 'request_rollback')),
  args            jsonb NOT NULL,
  requester       text NOT NULL,
  trace_id        text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  state           text NOT NULL DEFAULT 'pending'
                  CHECK (state IN ('pending', 'approved', 'executed', 'rejected', 'expired')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  decided_by      text,
  decided_at      timestamptz,
  executed_at     timestamptz,
  updated_by      text,
  card_channel    text,
  card_ts         text,
  CONSTRAINT expiry_is_short CHECK (expires_at <= created_at + interval '1 hour')
);
CREATE INDEX pending_actions_trace ON pending_actions (trace_id);

CREATE TABLE audit_log (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  actor     text NOT NULL,
  action_id text NOT NULL,
  trace_id  text,
  event     text NOT NULL,
  detail    jsonb NOT NULL DEFAULT '{}'
);

-- Every state change is audited by the database itself, in the same transaction,
-- so no code path can move an action without leaving a row. It also refuses any
-- transition that is not an arrow of the state machine.
CREATE FUNCTION audit_pending_action() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_log (actor, action_id, trace_id, event, detail)
    VALUES (NEW.requester, NEW.id, NEW.trace_id, 'requested',
            jsonb_build_object('action_type', NEW.action_type, 'args', NEW.args));
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ((OLD.state = 'pending' AND NEW.state IN ('approved', 'rejected', 'expired'))
         OR (OLD.state = 'approved' AND NEW.state = 'executed')) THEN
      RAISE EXCEPTION 'illegal pending action transition % -> %', OLD.state, NEW.state;
    END IF;
    INSERT INTO audit_log (actor, action_id, trace_id, event)
    VALUES (COALESCE(NEW.updated_by, 'system'), NEW.id, NEW.trace_id, NEW.state);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER pending_actions_audit AFTER INSERT OR UPDATE ON pending_actions
FOR EACH ROW EXECUTE FUNCTION audit_pending_action();

CREATE TABLE oncall_roster (
  slack_user_id text PRIMARY KEY,
  added_at      timestamptz NOT NULL DEFAULT now()
);
