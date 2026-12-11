# Security

## Reporting a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on this repository,
which reaches the owner privately. Include the steps to reproduce and what an attacker could gain.
This is a personal project, so there is no promised response time.

## Supported versions

Only the latest release on `main`.

## What the design protects

- The model reaches data only through the MCP server, whose database role can read incident data and
  insert a pending action, and nothing more.
- A change runs only after a person on the on-call roster approves it. The executor is not a tool.
- The web page listens on loopback, or requires a token elsewhere, and reads with a read-only
  session.
- Logs and traces are redacted before they are written.

## What it does not protect

- Prompt-level defences against injected instructions can be bypassed. Treat a model's answer and any
  proposed action as untrusted until checked.
- The passwords in `docker-compose.yml` are for a local database holding synthetic data. Do not reuse
  them anywhere else.
- It has not been reviewed or deployed for production use.
