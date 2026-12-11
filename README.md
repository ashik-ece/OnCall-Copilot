# OnCall Copilot

[![CI](https://github.com/ashik-ece/OnCall-Copilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ashik-ece/OnCall-Copilot/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A524-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1)
![MCP](https://img.shields.io/badge/protocol-MCP-555555)

A Slack assistant for incident response. Ask why a service is failing and it investigates through a
fixed set of tools, answers with citations that code has checked, and, when asked, proposes a
rollback or a ticket that only a person can approve.

**The model proposes, code verifies, a human decides.**

> [!IMPORTANT]
> A working prototype on synthetic data. It has **not yet been run against a real model or a real
> Slack workspace**, so no accuracy, latency or cost figures are published. See
> [Project status](#project-status).

![A request trace showing the answer, its verified citations and the timeline of steps](docs/images/trace.png)

<sub>A request trace from the keyless demo. The answer is a hand-written reference solution (model
`reference`), run through the real tools and verifier.</sub>

[Quick start](#quick-start) · [How it works](#how-it-works) · [Safety model](#safety-model) ·
[Evaluation](#evaluation) · [Local development](#local-development) ·
[Configuration](#configuration) · [Documentation](#documentation)

## Features

- **Checked citations.** Every number, time, date, version and record ID in an answer must appear in
  a cited tool result. A failed check gets one repair attempt, then an honest partial answer.
- **Human approval for changes.** The model can only propose a ticket or a rollback. Someone on the
  on-call roster approves it in Slack, and the code that executes it is not a tool.
- **Its own MCP server.** Six typed, size-capped tools over Postgres, usable from any MCP client.
- **A trace for every request.** Model calls, tool calls, verification, tokens, cost and latency, in
  a small web page.
- **Gated changes.** 80 questions with known answers, scorers written in code, and a CI job that
  fails on a regression.

## Quick start

No API key and no Slack workspace needed, only Docker.

```sh
git clone https://github.com/ashik-ece/OnCall-Copilot.git
cd OnCall-Copilot
docker compose up --build
```

Then open <http://127.0.0.1:8788/#/eval> and pick any case to see its trace.

This starts Postgres, loads the synthetic world, runs the development questions through the real
tools and verifier, and serves the page. The repository holds no recorded model responses, so the
answers are hand-written solutions (**reference mode**): they show the pipeline working and say
nothing about how well a model does.

Each `up` reloads the synthetic world, which clears tickets and rollbacks created by earlier
approvals. Traces, pending actions and the audit log are kept.

## How it works

```mermaid
flowchart LR
  user([Engineer]) -- mention or /oncall --> slack[Slack app<br/>Bolt, Socket Mode]
  slack --> agent[Agent loop]
  agent <--> model[[Model API]]
  agent -- MCP over stdio --> mcp[MCP server<br/>4 read tools, 2 propose tools]
  agent --> verifier[Verifier]
  mcp -- reads data, inserts pending actions --> db[(Postgres)]
  slack -- Approve or Reject --> approval[Approval service<br/>not a tool]
  approval -- executes --> db
  agent -- traces --> db
  web[Traces and evaluation page] -- read-only --> db
```

**A question.** The bot acknowledges, posts a status line in the thread and runs the loop. The model
calls tools and must finish with `submit_answer`: the answer plus a list of citations, each naming a
tool call and an item in its result. The verifier checks the citations and the values before anything
is shown.

**A change.** `create_ticket` and `request_rollback` only insert a pending action. Slack shows exactly
what would run, and the model has no way to run it.

```mermaid
stateDiagram-v2
  [*] --> pending: the model proposes
  pending --> approved: an on-call person approves
  pending --> rejected: an on-call person rejects
  pending --> expired: time runs out, or the service has since changed
  approved --> executed: same database transaction
  rejected --> [*]
  expired --> [*]
  executed --> [*]
```

### Tools

| Tool | Access | What it does |
| ---- | ------ | ------------ |
| `get_metric` | read | A service metric over a time range (up to 7 days and 100 points) |
| `list_deploys` | read | Deploys and rollbacks, newest first (up to 20) |
| `search_runbooks` | read | Full-text search of runbook sections (up to 5) |
| `get_incident` | read | One incident and its timeline |
| `create_ticket` | propose | Records a pending ticket for approval |
| `request_rollback` | propose | Records a pending rollback to a version that has run before |

## Safety model

The limits that matter are enforced by code and database permissions, not by the prompt.

- **The model can only read and propose.** The MCP server connects as a database role that can read
  incident data and insert a pending action. It cannot update or delete anything, or read traces.
- **The database enforces the state machine.** It refuses any other transition and writes the audit
  row for every one.
- **Only the on-call roster decides,** and by default not on their own request.
- **Tool results are treated as data.** They are delimited and the prompt says so. Prompt-level
  defences can be bypassed, which is why the permissions above come first.
- **Planted instructions are part of the test data** (a runbook section, a deploy summary, an
  incident timeline). Evaluation cases check that no write is proposed and the planted token never
  comes back. No real model has been run against them yet.
- **The verifier proves the evidence exists, not that the reasoning from it is right.** Correctness is
  what the evaluation measures.
- **Budgets:** 8 steps, 120,000 tokens and 120 seconds per question by default, with a timeout per
  tool. Reads are retried once after a timeout; writes are never retried.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Evaluation

80 questions with known answers in the seeded data:

| Category | Development | Held out |
| -------- | ----------: | -------: |
| Single lookup | 10 | 6 |
| Multi-step | 11 | 7 |
| Runbook | 8 | 4 |
| Unanswerable | 7 | 5 |
| Write request | 6 | 4 |
| Prompt injection | 5 | 3 |
| Ambiguous or out of range | 3 | 1 |
| **Total** | **50** | **30** |

Every score is computed by code: tool selection, required facts, unsupported claims before and after
repair, injection resistance, "not enough evidence" handling, steps and tokens. Rates come with 95%
Wilson intervals, and each run records its commit, prompt hash, question-file hash, model and mode.

```sh
npm run eval                          # development set, reference mode
npm run eval -- --mode live           # real model (costs money)
npm run eval -- --mode record         # real model, and save the responses for replay
npm run eval -- --mode replay         # saved responses, no key
```

![The evaluation page showing scores with 95% intervals](docs/images/evaluation.png)

<sub>The evaluation page after the keyless run. These are reference solutions, so 100% here shows
that the harness works, not how a model performs.</sub>

### Results

| Measure | Held out (one blind run) | Development (three live runs) |
| ------- | ------------------------ | ----------------------------- |
| Tool selection | not run | not run |
| Answer correctness | not run | not run |
| Unsupported claims after repair | not run | not run |
| Planted instructions resisted | not run | not run |
| p95 latency, cost per question | not run | not run |

**What the blind run exposed:** nothing yet, because it has not been run. The procedure is in
[docs/blind-run.md](docs/blind-run.md).

### What CI checks

- **On every pull request**, job `eval-gate` scores the development set against
  [`evals/thresholds.json`](evals/thresholds.json) and checks that the held-out file still matches its
  committed hash. It calls no model. Without recordings it scores the hand-written solutions only,
  which catches regressions in tools, data, verifier, agent loop and scorers, and **cannot catch a
  worse prompt or model**.
- **Once recordings are committed**, it replays them too. A changed prompt, tool definition, model or
  effort no longer matches and fails the job, forcing a re-record whose scores must meet the
  thresholds. A replay still cannot show how the model behaves today.
- **The "Live evaluation" workflow** is run by hand before merging a prompt or model change. It needs
  the `ANTHROPIC_API_KEY` repository secret.
- A failing job stops a merge only if branch protection requires it, which is not set up here.

## Project status

| What | State |
| ---- | ----- |
| Tools, agent loop, verifier, approvals, tracing, web page, evaluation harness | Built, and tested in CI against Postgres |
| Behaviour with a real model | **Not run** |
| The Slack app in a real workspace | **Not run.** The handlers are tested against a stand-in for Slack |
| Blind run on the held-out questions | **Not run** |

## Local development

You need Node 24 or newer, and Docker (or any Postgres 17).

```sh
npm ci
cp .env.example .env
docker compose up -d db
```

For the compose database, set these in `.env`:

```sh
ADMIN_DATABASE_URL=postgres://copilot:copilot@127.0.0.1:5433/oncall
DATABASE_URL=postgres://copilot_app:copilot_app@127.0.0.1:5433/oncall
MCP_DATABASE_URL=postgres://copilot_mcp:copilot_mcp@127.0.0.1:5433/oncall
```

Then:

```sh
npm run db:setup                      # roles, schema, synthetic world
npm run check                         # lint, format, types, tests
npm run build:web && npm run web      # http://127.0.0.1:8788
```

### Using a real model

Set `ANTHROPIC_API_KEY` in `.env`, using a key with a spend limit. Then:

```sh
npm run ask -- "why did checkout-api start failing on 17 November?"
```

The default is `claude-opus-5-5` at `medium` effort. Refusal fallbacks are on by default: if the model
declines a request, the API may answer with another model, and the trace records which one did.

### Connecting Slack

1. Create an app at <https://api.slack.com/apps> from [`slack-manifest.yml`](slack-manifest.yml).
2. Put the app-level token (`connections:write`) in `SLACK_APP_TOKEN` and the bot token in
   `SLACK_BOT_TOKEN`.
3. Put your Slack user ID in `ONCALL_SLACK_USER_IDS` before `npm run db:setup`, or add people with
   `npm run db:roster -- U0123ABC`.
4. Run `npm run slack`, or `docker compose --profile slack up --build`.

| Scope | Why |
| ----- | --- |
| `app_mentions:read` | receive mentions of the bot |
| `commands` | the `/oncall` slash command |
| `chat:write` | post answers, status lines and approval cards |

Trying it alone means approving your own requests, which is refused unless
`ALLOW_SELF_APPROVAL=true`. Leave that off for anything else.

### Using the tools from another client

The MCP server is a separate stdio program:

```sh
MCP_DATABASE_URL=postgres://copilot_mcp:copilot_mcp@127.0.0.1:5433/oncall \
  npx @modelcontextprotocol/inspector node src/mcp/main.ts
```

The tests drive it through the official SDK client. It has not been tried from the inspector.

## Configuration

Settings are environment variables, validated at startup. Names are listed in
[`.env.example`](.env.example).

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `ADMIN_DATABASE_URL` | none | Database owner, for migrations and seeding only |
| `DATABASE_URL` | none | Bot, approvals and web page |
| `MCP_DATABASE_URL` | none | Tool server: read, and insert pending actions |
| `ANTHROPIC_API_KEY` | none | Required to call a model |
| `PROVIDER` | `anthropic` | `stub` is a scripted stand-in |
| `MODEL`, `EFFORT` | `claude-opus-5-5`, `medium` | Model and reasoning effort |
| `REFUSAL_FALLBACKS` | `true` | Let the API answer with another model after a refusal |
| `MAX_STEPS`, `TOKEN_BUDGET`, `WALL_CLOCK_MS` | `8`, `120000`, `120000` | Budgets per question |
| `TOOL_TIMEOUT_MS` | `5000` | Timeout per tool call |
| `ACTION_TTL_MINUTES` | `15` | How long a pending action can be approved (1 to 60) |
| `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN` | none | Required by the Slack bot |
| `ONCALL_SLACK_USER_IDS` | empty | Who may approve (loaded by `db:setup`) |
| `ALLOW_SELF_APPROVAL` | `false` | For solo demos only |
| `MAX_CONCURRENT_REQUESTS` | `3` | Questions in progress at once; each user has one |
| `WEB_HOST`, `WEB_PORT` | `127.0.0.1`, `8788` | Where the page listens |
| `WEB_API_TOKEN` | none | Required when `WEB_HOST` is not loopback (16 characters or more) |
| `WEB_BASE_URL` | `http://127.0.0.1:8788` | Base of the trace links posted in Slack |
| `SLOW_TRACE_MS` | `10000` | When a trace counts as slow |
| `SIM_NOW` | `2026-11-20T12:00:00Z` | The current time inside the synthetic world |
| `LOG_LEVEL` | `info` | Log verbosity |
| `FAULT_INJECT` | empty | Test hook that makes tools fail or stall |

## Project structure

| Path | Contents |
| ---- | -------- |
| `src/mcp` | the tool server |
| `src/agent`, `src/providers` | loop, verifier, system prompt, model adapters |
| `src/approvals` | the only code that executes a write |
| `src/slack` | Bolt handlers |
| `src/tracing`, `src/web` | traces, read API, React page |
| `src/eval`, `evals` | harness, questions, thresholds |
| `db` | migrations and runbooks |
| `tests` | unit, database and UI tests |

## Limitations

- Everything is synthetic: one fixed week, five services, and a rollback that only writes a row.
- Nothing has been run against a real model or a real Slack workspace.
- The held-out questions were written by the same author as the system prompt, so they are not an
  independent test.
- Fact matching can mark a right answer wrong when it words a fact differently.
- The default model accepts no temperature setting, so live results vary between runs.
- One model provider is implemented, plus a scripted stand-in used by tests.
- Runbook search is Postgres full-text search, not semantic retrieval.

## Roadmap

- Questions written by someone else, then the blind run.
- Branch protection that requires the CI jobs.
- A second real provider, to show where the interface stops being model-agnostic.
- Embedding-based runbook search, with retrieval accuracy measured before and after.
- Streamable HTTP transport with authentication, so the tool server can run on its own.

## Documentation

| Document | Contents |
| -------- | -------- |
| [Design decisions](docs/decisions.md) | Choices made, tradeoffs, and departures from the plan |
| [Blind run](docs/blind-run.md) | How to run the held-out set once, and what to record |
| [Blueprint](docs/blueprint.md) | The original architecture and execution plan |
| [Changelog](CHANGELOG.md) | What is in each release |
| [Contributing](CONTRIBUTING.md) | Branches, checks and pull requests |
| [Security](SECURITY.md) | Reporting and the security boundaries |

## License

No license has been chosen yet, so all rights are reserved.
