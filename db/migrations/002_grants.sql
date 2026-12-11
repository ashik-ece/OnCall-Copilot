-- copilot_app: the bot, the approval service, tracing and the traces API.
-- copilot_mcp: the MCP server, which the model drives. It can read incident data
-- and propose an action, and nothing else.

GRANT USAGE ON SCHEMA public TO copilot_app, copilot_mcp;

GRANT SELECT ON services, deploys, metrics, incidents, incident_events, runbooks, runbook_sections
  TO copilot_app, copilot_mcp;

-- MCP role: it cannot name state, decided_by or any other approval column on insert,
-- so a new action is always 'pending', and it has no UPDATE or DELETE anywhere.
GRANT SELECT ON pending_actions TO copilot_mcp;
GRANT INSERT (action_type, args, requester, trace_id, idempotency_key, expires_at)
  ON pending_actions TO copilot_mcp;

-- App role: moves actions through the state machine and executes approved ones.
GRANT SELECT, UPDATE ON pending_actions TO copilot_app;
GRANT INSERT ON deploys, tickets TO copilot_app;
GRANT USAGE ON SEQUENCE rollback_deploy_seq, ticket_seq TO copilot_app;
GRANT SELECT ON tickets TO copilot_app;

-- Append-only: read and insert, never update or delete.
GRANT SELECT, INSERT ON audit_log TO copilot_app;

GRANT SELECT, INSERT ON oncall_roster TO copilot_app;
