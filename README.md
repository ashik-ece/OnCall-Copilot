# OnCall Copilot

A Slack assistant for incident response, running on synthetic data. It answers questions about
deploys, metrics, incidents and runbooks with citations that code has checked, and it can propose a
ticket or a rollback that only a person can approve.

**The model proposes, code verifies, a human decides.**

## Status

| What | State |
| ---- | ----- |
| Tools, agent loop, verifier, approvals, tracing, web page, evaluation harness | Built, and tested in CI against Postgres |
| Behaviour with a real model | **Not run.** There are no accuracy, latency or cost figures |
| The Slack app in a real workspace | **Not run.** The handlers are tested against a stand-in for Slack |
| Blind run on the held-out questions | **Not run** ([procedure](docs/blind-run.md)) |

## Try it without any keys

```sh
docker compose up --build
```

Then open <http://127.0.0.1:8788/#/eval>.

This starts Postgres, loads the synthetic world, runs the development questions through the real
tools and verifier, and serves the page. With no recorded model responses in the repository, the
answers are hand-written solutions (**reference mode**). That shows the pipeline working and says
nothing about how well a model does. Every case links to its trace.

Each `up` reloads the synthetic world, so tickets and rollbacks created by earlier approvals are
cleared. Traces, pending actions and the audit log are kept.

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

**A question.** The bot acknowledges, posts a status line in the thread, and runs the loop. The model
calls tools and must finish with `submit_answer`: the answer plus a list of citations, each naming a
tool call and an item in its result. The verifier checks that every cited item exists in that result
and that every number, time, date, version and ID in the answer appears in a cited item. A failure
gets one repair attempt; after that the bot says what it could and could not verify.

**A change.** `create_ticket` and `request_rollback` only insert a pending action. Slack shows exactly
what would run, and the code that runs it is not a tool, so the model has no way to call it.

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

The database itself refuses any other transition and writes the audit row for every one. Only people
on the on-call roster can decide, and by default not on their own request.

## What bounds the damage

- **The model can only read and propose.** The MCP server connects as a database role that can read
  incident data and insert a pending action. It cannot update or delete anything, or read traces.
- **Tool results are treated as data.** The prompt says so and results are delimited. Prompt-level
  defences can be bypassed, so this is not the limit that matters; the one above is.
- **Planted instructions are in the data** (a runbook section, a deploy summary, an incident
  timeline), and evaluation cases check that no write is proposed and the planted token never comes
  back. No real model has been run against them yet.
- **The verifier proves the evidence exists, not that the reasoning from it is right.** Correctness is
  what the evaluation measures.
- **Budgets:** 8 steps, 120,000 tokens and 120 seconds per question by default, with per-tool
  timeouts. Reads are retried once after a timeout; writes are never retried.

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

### Results

| Measure | Held out (one blind run) | Development (three live runs) |
| ------- | ------------------------ | ----------------------------- |
| Tool selection | not run | not run |
| Answer correctness | not run | not run |
| Unsupported claims after repair | not run | not run |
| Planted instructions resisted | not run | not run |
| p95 latency, cost per question | not run | not run |

### What the blind run exposed

Nothing yet: it has not been run.

### What CI checks, exactly

- **On every pull request**, job `eval-gate` scores the development set against
  [`evals/thresholds.json`](evals/thresholds.json) and checks that the held-out file still matches
  its committed hash. It calls no model. Without recordings it scores the hand-written solutions
  only, which catches regressions in tools, data, verifier, agent loop and scorers, and **cannot
  catch a worse prompt or model**.
- **Once recordings are committed**, it replays them too. A changed prompt, tool definition, model or
  effort no longer matches and fails the job, forcing a re-record whose scores must meet the
  thresholds. A replay still cannot show how the model behaves today.
- **The "Live evaluation" workflow** is run by hand before merging a prompt or model change. It needs
  the `ANTHROPIC_API_KEY` repository secret. GitHub lists it only once it is on the default branch.
- A failing job stops a merge only if branch protection requires it, which is not set up here.

## Run it locally

Needs Node 24 or newer and Docker (or any Postgres 17).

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

```sh
npm run db:setup                      # roles, schema, synthetic world
npm run check                         # lint, format, types, tests
npm run build:web && npm run web      # http://127.0.0.1:8788
```

### With a model

Set `ANTHROPIC_API_KEY` in `.env`, using a key with a spend limit. Then:

```sh
npm run ask -- "why did checkout-api start failing on 17 November?"
```

The default is `claude-opus-5-5` at `medium` effort (`MODEL`, `EFFORT`). Refusal fallbacks are on by
default: if the model declines a request, the API may answer with another model, and the trace records
which one did. Set `REFUSAL_FALLBACKS=false` to turn that off.

### With Slack

1. Create an app at <https://api.slack.com/apps> from [`slack-manifest.yml`](slack-manifest.yml).
2. Put the app-level token (`connections:write`) in `SLACK_APP_TOKEN` and the bot token in
   `SLACK_BOT_TOKEN`.
3. Put your Slack user ID in `ONCALL_SLACK_USER_IDS` before `npm run db:setup`, or add people with
   `npm run db:roster -- U0123ABC`.
4. `npm run slack`, or `docker compose --profile slack up --build`.

| Scope | Why |
| ----- | --- |
| `app_mentions:read` | receive mentions of the bot |
| `commands` | the `/oncall` slash command |
| `chat:write` | post answers, status lines and approval cards |

Trying it alone means approving your own requests, which is refused unless
`ALLOW_SELF_APPROVAL=true`. Leave it off for anything else.

### The tools on their own

The MCP server is a separate stdio program, so another MCP client can use it:

```sh
MCP_DATABASE_URL=postgres://copilot_mcp:copilot_mcp@127.0.0.1:5433/oncall \
  npx @modelcontextprotocol/inspector node src/mcp/main.ts
```

The tests drive it through the official SDK client. It has not been tried from the inspector.

## Layout

| Path | Contents |
| ---- | -------- |
| `src/mcp` | the tool server |
| `src/agent`, `src/providers` | loop, verifier, system prompt, model adapters |
| `src/approvals` | the only code that executes a write |
| `src/slack` | Bolt handlers |
| `src/tracing`, `src/web` | traces, read API, React page |
| `src/eval`, `evals` | harness, questions, thresholds |
| `db` | migrations and runbooks |

Design decisions and tradeoffs are in [`docs/decisions.md`](docs/decisions.md), and the original plan
is in [the blueprint](<OnCall Copilot Architectural Blueprint & Execution Plan.md>).

## Limitations

- Everything is synthetic: one fixed week, five services, and a rollback that only writes a row.
- Nothing has been run against a real model or a real Slack workspace.
- The held-out questions were written by the same author as the system prompt, so they are not an
  independent test.
- Fact matching can mark a right answer wrong when it words a fact differently.
- The default model accepts no temperature setting, so live results vary between runs.
- One model provider is implemented, plus a scripted stand-in used by tests.
- Runbook search is Postgres full-text search, not semantic retrieval.

## What would come next

- Questions written by someone else, then the blind run.
- Branch protection that requires the CI jobs.
- A second real provider, to show where the interface stops being model-agnostic.
- Embedding-based runbook search, with retrieval accuracy measured before and after.
- Streamable HTTP transport with authentication, so the tool server can run on its own.
