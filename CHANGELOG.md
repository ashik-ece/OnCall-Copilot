# Changelog

Versions follow [Semantic Versioning](https://semver.org/). Before 1.0.0, any release may change
behaviour.

## [0.1.0] - 2026-12-11

First release. It has been tested with stand-ins for the model and for Slack, not with either real
service.

### Added

- MCP server with four read tools and two propose-only write tools over a seeded Postgres world.
- Agent loop with step, token and time budgets, and a deterministic citation verifier with one repair
  attempt.
- Slack app: mentions, the `/oncall` command, threaded follow-ups and approval cards.
- Approval service with an on-call roster, expiry, and a database-enforced state machine and audit
  log.
- Request tracing, a read-only API and a web page for traces and evaluation runs.
- Evaluation harness with 50 development and 30 held-out questions, record and replay, and a CI gate.
- One-command local stack with Docker Compose that needs no keys.

[0.1.0]: https://github.com/ashik-ece/OnCall-Copilot/releases/tag/v0.1.0
