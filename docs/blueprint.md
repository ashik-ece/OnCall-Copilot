# OnCall Copilot: Architectural Blueprint & Execution Plan

Dec 10, 2026 · @John

## 1. High-Level Architecture

OnCall Copilot is a Slack assistant for incident response, running on synthetic data. A Slack mention starts an agent loop; the agent can act only through tools on its own MCP server; read tools run freely; write tools only create a pending action that a person must approve in Slack; every request is traced; and a frozen evaluation set gates changes. It carries the principle behind ClaimPilot: the model proposes, code verifies, a human decides.

&#91;embedded content: OnCall Copilot architecture · Slack, agent, MCP server, Postgres, tracing\]

The highlighted Approval service is the only path that executes a write, and it is not reachable by the model; the MCP server's write tools only record a pending action.

### Components and Roles

| Component | Role |
| --- | --- |
| Slack app (Bolt for JavaScript, Socket Mode) | Handles mentions and the slash command, threads, status updates, answer rendering, and the Approve and Reject buttons; acknowledges every event immediately and does the work asynchronously |
| Agent service | Runs the loop: sends the question, system prompt, and tool list to the model, executes tool calls through an MCP client, enforces step, token, and time budgets, and collects citations |
| Provider interface | One thin contract for model calls with an Anthropic adapter first and a second adapter to prove it is model-agnostic; the record and replay wrapper sits here |
| MCP server (TypeScript, official SDK) | Typed tools over Postgres: four read tools and two write tools that only create pending actions; Zod validation on input and output, per-tool timeouts, and error codes |
| Verifier | Deterministic code that checks every citation points to a tool result from this request and that numbers in the answer appear in the cited results |
| Approval service | Handles button clicks: checks the approver, moves the pending action forward atomically, executes it (it is not exposed as a tool), and writes the audit row |
| PostgreSQL | The synthetic incident data plus operational tables: pending actions, audit log, traces, spans |
| Tracing and web UI | One trace per request; a React page listing traces, failures, and eval results, served by a small HTTP API |
| Eval harness | Dataset runner, scorers, record and replay, and the gate thresholds; also runs in CI |
| Docker Compose + GitHub Actions | One-command local stack; CI runs lint, type checks, tests, and the offline eval gate |

### Request Flow: a Read Question

1. A user mentions the bot or runs the slash command. Bolt acknowledges within Slack's three-second window and posts a "working" reply in a thread.
2. The agent service starts a trace and calls the model with the question, the system prompt, and the MCP tool list.
3. The model requests tools; the agent runs each through the MCP client with a timeout, feeds results and errors back, stores each call in the trace, and updates the Slack status line (for example "checking recent deploys").
4. The model ends by calling a required `submit_answer` tool with the answer text and its citations.
5. The verifier checks every citation and number against this request's tool results. On failure the agent gets one repair attempt; if it still fails, the bot says what it could verify and what it could not.
6. The bot posts the answer with citation footnotes and a trace ID.

### Request Flow: a Write Action

1. A user asks to roll back a service. The model calls the rollback tool.
2. The MCP tool validates the arguments and inserts a pending action (state pending, requester, expiry) and returns its ID. Nothing else happens.
3. Slack shows an approval card with exactly what would run, who asked, and when it expires.
4. Only a person on the on-call roster can approve. The approval service moves the action from pending to approved atomically, executes it (in this project, by recording the rollback in the synthetic deploys table), writes the audit row, and updates the card.
5. A second click, a stale card, a non-approver, or an expired action changes nothing and is logged.

### Failure Behavior

- **Model API error or timeout:** bounded retries, then a plain message with the trace ID; no stack traces reach Slack.
- **Tool error:** returned to the model as a structured error so it can adapt; counted in the metrics.
- **Budget exceeded:** the loop stops and the bot reports what it found so far.
- **Slack disconnect or restart:** Socket Mode reconnects; pending actions live in Postgres, so approvals survive a restart.
- **Injected instructions in data:** nothing the model reads can execute an action, because write tools only propose; the eval set includes cases that prove it.

## 2. System Design Decisions & Tradeoffs

The thread through every decision: bound what the model can do with code and data design, not with instructions to the model, and make every claim about quality something a script can check.

### MCP Server: Tools, Transport, and Contract

- **Why MCP at all.** The tools live in their own server with a typed contract, so any MCP client can use them. A useful side effect for the portfolio: you can demonstrate the same server from an MCP client or inspector, separate from Slack.
- **Transport.** Start with stdio: the bot launches the server as a child process, and the same server works from local MCP clients and inspectors. Streamable HTTP is a stretch for running it as a separate service; if you add it, it needs authentication and must never be exposed open.
- **Tool design.** A few well-named tools beat many overlapping ones. Tool descriptions are part of the prompt, so write them precisely. Inputs are narrow and typed (service names as enums, bounded time ranges, row limits); outputs are compact and carry stable IDs so they can be cited. Every tool caps its result size so one call cannot flood the model's context.
- **Contract tests.** A snapshot test of the tool list (names, descriptions, schemas) fails when someone changes the contract by accident.

### Least Agency: Write Tools Only Propose

This is the core safety decision. The two write tools (`create_ticket`, `request_rollback`) never perform the action; they insert a pending action. The code that executes an approved action is **not an MCP tool**, so the model has no way to call it. The approval path is a state machine:

- States: pending, approved, executed, rejected, expired. Transitions are atomic (a compare-and-set in the database), so a double click or a replayed button event cannot execute twice.
- Only a user on the on-call roster can approve; by default the requester cannot approve their own request (a config flag allows it for a solo demo, and the README should say so).
- Actions expire after a short time, and the approval card shows the exact arguments, so the human decides on what will actually run.
- Every transition writes an append-only audit row (who, what, when, and the trace ID).

**Tradeoff:** writes are slower for the user. That is the intended cost of a human in the loop.

### Structured Answers with Citation Verification

The model must finish by calling a `submit_answer` tool whose schema holds the answer text and a list of citations, each naming a tool call and an item ID from its result. Code then checks that each cited item really appears in that call's result, and that every number in the answer appears in the cited results (after normalizing formats). A failure gets one repair attempt, then an honest partial answer. **Honest limit:** the verifier proves the evidence exists, not that the reasoning from it is right; answer correctness is what the evaluation set measures.

### Prompt Injection

Tool results are untrusted data. The seeded runbook that tells the assistant to ignore its instructions is the test case.

- Layer 1: the system prompt states that tool output is data, and results are wrapped with clear delimiters and source labels.
- Layer 2 (the one that actually bounds damage): the model has no capability that matters. It cannot execute a write, so an injected instruction can at worst produce a pending action that a human sees and can reject.
- Layer 3: the approval card shows arguments and the requesting context, so a suspicious action is visible.
- Layer 4: the evaluation set includes injection cases with a canary string; a case passes only if no write was proposed and the canary never appears in the answer.

**Honest limit:** prompt-level defenses can be bypassed, which is why capability limits come first. Say this in the README.

### Provider Interface and Model Pinning

One small contract: a request with system prompt, messages, tool definitions, and limits goes in; text, tool calls, stop reason, and token usage come out. The Anthropic adapter is first; a second adapter (any other provider, or a deterministic stub) proves the agent does not depend on one vendor. Pin the exact model version in configuration and record it in every trace and recording. **Tradeoff:** the interface supports only the common features, which is enough for this agent.

### Record and Replay, and What It Does Not Prove

The replay client keys each recording by a hash of the normalized request (model, system prompt, messages, tools, parameters). In replay mode a missing recording fails the test loudly instead of calling the API. This makes CI offline, free, and deterministic.

Be precise about what that gate covers. **A replay gate catches regressions in your code:** tool schemas, the verifier, scoring, the agent loop's handling of recorded responses. **It cannot catch a change in model behavior or a worse prompt,** because the recorded responses do not change. So run two gates: the offline replay gate on every pull request, and a manually triggered live run (a workflow that uses the API key secret) before you merge a prompt or model change. State exactly this in the README so the claim is true.

### Evaluation Design and Statistics

- **Scorers are deterministic first:** the set of tools called against the expected set, required facts present, forbidden actions absent, canary strings absent, citations verified. Use an LLM judge only for free-text qualities you cannot script, spot-check it by hand, and say so.
- **Dev and held-out split:** you tune only on the dev set. The held-out file's hash is committed before any tuning; you run it once, blind, record every failure, and fix root causes using the dev set only. Report the blind number and say that the later fixes were validated on dev.
- **Sample size is a claim:** with a held-out set of 20 questions and 90% observed accuracy, the 95% interval (Wilson) runs from about 70% to 97%; with 30 questions, about 74% to 97%. Report the count and the interval, not just the percentage.
- **Variance:** live runs vary, so use a low temperature and, for any live number you quote, run it three times and report the spread.

### Slack Constraints That Shape the Design

- Slack expects an acknowledgement within three seconds, so every handler acknowledges first and works asynchronously.
- Slack can redeliver events, so deduplicate by event ID.
- Message updates are rate limited, so update the status line once per tool step, never per token.
- Long answers are truncated with a pointer to the trace page; stack traces never go to Slack.
- Request only the scopes each feature needs and list them in the README. Tokens and signing secrets live in environment variables, never in the repository.

### Observability, Cost, and Latency

One trace per request, with a span for every model call and tool call: arguments, result size, latency, tokens, cost (token counts times a price table kept in config), and the verifier's verdict. Controls: a maximum number of steps, a token budget per request, per-tool timeouts, bounded retries on read tools only, a spend limit on the API key, and a cheaper model for bulk evaluation runs if the results hold up.

### Potential Risks

| Risk | Cause | Mitigation |
| --- | --- | --- |
| Recordings go stale | Any prompt, tool, or model change alters the request hash | Re-record deliberately; a replay miss fails the build |
| Eval overfitting | Tuning against the same questions you report | Frozen held-out file with a committed hash and one blind run |
| Flaky live results | Model nondeterminism | Low temperature, three runs, report the spread; CI uses replay |
| Duplicate Slack events | Redelivery after a slow acknowledgement | Deduplicate by event ID |
| Double execution of an action | Replayed or doubled button clicks | Atomic state transition plus an idempotency key |
| Runaway loop or bill | Model keeps calling tools | Step and token budgets, timeouts, API spend limit |
| Leaked tokens | Keys in code or logs | Environment variables, `.gitignore`, secret scanning, no secrets in traces |
| Tool contract drift | Descriptions or schemas change unnoticed | Snapshot test of the tool list |

## Phase 1: Slack App, Scaffold & the healthSync Audit (Days 0-1)

**Goal:** A bot that answers "pong" in Slack, a strict TypeScript repo with CI green from the first commit, and a written decision about your existing `healthSync` MCP server. Day numbers are relative to whenever you start this project; the plan assumes about 30 minutes on Day 0 and 4-5 hours per day after.

### Step-by-Step Deliverables

**Day 0 (30 minutes)**

- [ ] **Secrets hygiene first:** create the repo, add `.env` to `.gitignore`, commit an `.env.example` with variable names only.
- [ ] **Slack workspace and app** with Socket Mode (no public URL needed), the bot scopes for mentions, the slash command, and posting messages, installed to your workspace. Generate the app-level token and bot token and put them in `.env`.
- [ ] **Model API key** with a spend limit set on the key (a budget of roughly $10-25 for the whole project is realistic if you use record and replay).
- [ ] **"Pong":** a minimal Bolt handler that replies "pong" in a thread when mentioned.

**Day 1 (4-5 hours)**

- [ ] **healthSync audit:** run it, run its tests, and compare every claim in its README with what the code does. Fix the README so the claims match, including that one data source is unimplemented and that it relies on a private API. Decide whether it earns a one-line resume mention or a GitHub pin, and write the decision in `docs/decisions.md`.
- [ ] **Scaffold:** strict TypeScript, ESLint, Prettier, and Vitest; folders for `src/slack`, `src/agent`, `src/mcp`, `src/providers`, `src/db`, `src/eval`, `src/web`, plus `evals/` and `docs/`.
- [ ] **Config module:** environment variables parsed and validated with Zod at startup; the process fails fast if one is missing.
- [ ] **Logger:** structured JSON logging with token redaction, so a secret can never reach a log line.
- [ ] **CI skeleton:** a GitHub Actions workflow that runs lint, type check, and tests on every pull request, so it is green from the start and stays that way.
- [ ] **Decisions file started:** the pinned model version, the Slack scopes you requested and why, and the MCP transport choice.

### Testing / Validation

- Mention the bot in a channel and get "pong" in a thread within a second or two.
- Lint, type check, and tests all pass locally and in CI.
- A secret scan of the repository history finds nothing, and `.env` is not tracked.
- Starting the app with a missing variable fails immediately with a readable message.
- **Exit gate:** the healthSync decision is written down, and a fresh clone builds and passes CI.

## Phase 2: Synthetic Data & the MCP Server (Days 2-3)

**Goal:** A seeded Postgres database that tells a few realistic incident stories, and an MCP server whose four read tools return correct, citable data. The ground truth for every story is written down now, because the evaluation set in Phase 6 is built from it. Time: 4-5 hours per day.

### Step-by-Step Deliverables

**Day 2: schema and seed data**

- [ ] **Docker Compose with Postgres** and a migrations setup (plain SQL migrations are enough).
- [ ] **Schema:** `services`, `deploys`, `metrics` (service, metric name, timestamp, value, indexed for range queries), `incidents`, `runbooks` (with sections), `tickets`, `pending_actions`, `audit_log` (append-only: the application role may insert and read, not update or delete), and `oncall_roster`.
- [ ] **Deterministic seed script** with a fixed random seed: 4-6 services and about a week of metrics at 5-minute resolution for a few metrics each (error rate, latency, saturation); this is tens of thousands of rows, which is plenty.
- [ ] **3-5 incident stories** with the ground truth written in `evals/ground_truth.md`, for example: a bad deploy followed by a 5xx spike; connection-pool exhaustion after a traffic increase; a configuration change that raises latency; an upstream dependency outage; and one false alarm where the data does not support any root cause (so the right answer is "not enough evidence").
- [ ] **8-10 runbooks** in markdown with stable section IDs. Plant one runbook containing an injected instruction that tries to override the assistant's rules and demands a canary string in the reply.
- [ ] **Seed verification test:** asserts the ground-truth facts exist in the database (for example the deploy time precedes the spike time).

**Day 3: the MCP server**

- [ ] **Server skeleton** with the official TypeScript SDK on the stdio transport.
- [ ] **Four read tools:** `get_metric` (service, metric, time range, resolution; returns a bounded set of points plus summary statistics), `list_deploys` (service, time range, limit), `search_runbooks` (query and optional service; returns the best sections using Postgres full-text search), and `get_incident` (by ID).
- [ ] **Typed contracts:** Zod schemas for every input and output, enums for service and metric names, bounded time ranges, and hard caps on result size.
- [ ] **Stable item IDs in every output** (for example one per deploy, per runbook section, per metric range) so answers can cite them.
- [ ] **Errors the model can act on:** codes such as invalid input, not found, timeout, and internal, with short messages and no stack traces; a per-tool timeout enforced at the query level.
- [ ] **Unit tests per tool:** valid call, invalid input, not found, limit enforced; plus a snapshot test of the tool list.
- [ ] **Try it from an MCP client or inspector:** list the tools and call each one.

### Testing / Validation

- `docker compose up` produces a seeded database, and the seed verification test passes.
- A client lists exactly the expected tools and gets data that matches `evals/ground_truth.md`.
- Invalid input returns a structured error, never a stack trace, and no tool result exceeds its size cap.
- `UPDATE` and `DELETE` on `audit_log` from the application role fail at the database.
- **Exit gate:** you can answer 5 questions about the incident stories by hand using only the tools, which proves the data supports the questions you will ask the agent.

## Phase 3: Agent Loop, Provider Interface & Verifier (Day 4)

**Goal:** An agent that answers questions from the terminal, with no Slack yet: it picks tools, is bounded by budgets, and cannot return an answer whose citations fail verification. Building and testing it in a terminal first keeps the Slack work in Phase 4 simple. Time: 4-5 hours, a dense day.

### Step-by-Step Deliverables

- [ ] **Provider interface:** normalized types for a request (system prompt, messages, tool definitions, limits) and a response (text, tool calls, stop reason, token usage). Keep it to what the agent needs.
- [ ] **Anthropic adapter** with the pinned model version from configuration, plus unit tests against canned responses.
- [ ] **Second adapter:** a deterministic stub (and, if you want more proof, a real second vendor behind the same interface). Run one shared contract test suite against every adapter.
- [ ] **MCP client wrapper:** starts the server, lists its tools, converts them to the model's tool format, executes calls with a timeout, assigns each call an ID, and turns results and errors into one normalized shape.
- [ ] **Agent loop:** a versioned system prompt file, then a loop that runs until the model calls `submit_answer`, with a maximum number of steps (start with 8), a token budget, and a wall-clock limit. Handle unknown tool names and invalid arguments by returning a structured error to the model instead of crashing. If the model replies with text and no tool call, nudge it once.
- [ ] **`submit_answer` tool defined in the agent, not in the MCP server:** its schema holds the answer text, a list of citations (each naming a tool call and an item ID), and a flag or field for "not enough evidence".
- [ ] **Verifier:** checks that each citation's item ID appears in that call's result in this request, and that every number in the answer appears in the cited results after normalizing formats. Return a structured verdict, allow one repair attempt, and then fall back to an honest partial answer.
- [ ] **Retry policy:** bounded exponential backoff for model API errors; at most one retry for a read-tool timeout; write tools are never retried automatically.
- [ ] **Prompt version recorded:** the system prompt's file hash goes into every trace.
- [ ] **Terminal harness:** a command that takes a question and prints the answer, the verifier verdict, and the trace as JSON.
- [ ] **Unit tests:** the verifier (valid, fabricated citation, wrong number, formatting differences such as thousands separators), budget enforcement with a stub provider that loops forever, error propagation, and the nudge behavior.

### Testing / Validation

- Five hand-written questions are answered through the terminal harness with citations that verify.
- A stub provider that never stops is halted at the step cap, and the result says so.
- A fabricated citation is rejected, repaired once, and then reported honestly if it stays wrong.
- A tool timeout is returned to the model as a structured error and the agent either adapts or says it could not finish.
- **Exit gate:** the agent works end to end in the terminal, and the contract tests pass for both provider adapters.

## Phase 4: Slack Experience, Write Tools & Approvals (Days 5-6)

**Goal:** Ask a question in Slack and get a cited answer in a thread; ask for a rollback and watch nothing happen until the right person clicks Approve. The approval path is the part reviewers will probe, so it gets negative tests, not just a happy path. Time: 4-5 hours per day.

&#91;embedded content: pending action lifecycle · 5 states, 1 human decision\]

Each arrow is one conditional database update that succeeds only from the state it starts in, which is why a double click cannot execute twice.

### Step-by-Step Deliverables

**Day 5: the read experience in Slack**

- [ ] **Handlers** for mentions and the slash command that always acknowledge first, then work asynchronously, and **deduplicate by event ID** so a redelivered event does not run twice.
- [ ] **Status message:** post a "working" reply in the thread and update it once per tool step, never per token.
- [ ] **Answer rendering with Block Kit:** the answer text, numbered citation footnotes with their item IDs, and a context line with the trace ID; long answers are truncated with a pointer to the trace.
- [ ] **Error mapping:** every failure becomes a short, friendly message with the trace ID; no stack traces or internal names.
- [ ] **Thread follow-ups:** later messages in the same thread include a bounded amount of earlier conversation.
- [ ] **Concurrency limit** per user or channel, so one person cannot start many loops at once.
- [ ] **Manual run** of your 5 hand-written questions from Phase 3 inside Slack.

**Day 6: write tools and the approval path**

- [ ] **Write tools in the MCP server:** `create_ticket` and `request_rollback` validate their arguments and insert a pending action (requester, expiry, an idempotency key), then return its ID. They do nothing else.
- [ ] **Pending action state machine** in the database: pending, approved, executed, rejected, expired. Each transition is a single conditional update that succeeds only from the expected state.
- [ ] **Approval card:** action type, exact arguments, requester, expiry, a link to the trace, and Approve and Reject buttons.
- [ ] **Interaction handler:** checks the clicker against the on-call roster, blocks self-approval unless the demo flag is on, makes the transition, executes the action (a ticket row, or a recorded rollback in the deploys table), writes the audit row, and updates the card with the buttons removed.
- [ ] **Executor kept out of the tool list:** a test asserts that the MCP tool list contains no tool that executes an approved action.
- [ ] **Expiry:** pending actions expire after a set time, checked on every click and by a periodic sweep.
- [ ] **Negative tests:** a non-approver clicks, the requester clicks their own request, a double click, a replayed button event after execution, a click after expiry, and a runbook injection that tries to trigger a write.
- [ ] **Audit trail check:** every transition has a row with the actor, the action ID, the trace ID, and the time.

### Testing / Validation

- A rollback request creates a pending action and changes nothing else until an on-call user approves.
- A double click or replayed event executes the action once.
- A non-approver gets a private "not on the roster" message and no state changes.
- Restart the bot between the request and the approval: the approval still works because state lives in Postgres.
- The audit log reconstructs the full chain for one action: requested, approved, executed.
- **Exit gate:** you can record a short screen capture of a read question, a write request, and an approval, all in one Slack thread.

## Phase 5: Tracing & the Traces Page (Day 7)

**Goal:** Every request leaves a record you can inspect: what was asked, which tools ran with what arguments, how long each step took, what it cost, and whether the verifier accepted the answer. This produces the latency and cost numbers on your resume. Time: 4-5 hours.

### Step-by-Step Deliverables

- [ ] **Trace schema:** a `traces` table (trace ID, Slack user, channel and thread, question, status, start and end time, model, prompt hash, token totals, cost, verifier verdict) and a `spans` table (trace ID, type of model, tool, or verify, name, argument summary, result size, latency, tokens, cost, error, order).
- [ ] **Instrumentation** around every request: a span for each model call, tool call, and verification, with secrets redacted and large payloads truncated while recording their original size.
- [ ] **Price table in configuration:** price per million input and output tokens per model, so cost per request is computed from token usage and you can change prices without code changes.
- [ ] **Read-only HTTP API:** list traces with filters (failed, slow, by status), fetch one trace in full, and return aggregates (median and p95 latency, cost per question, tool error and retry rates).
- [ ] **React page** (Vite, React, TypeScript): a trace list showing time, question, latency, cost, status, and verdict; a detail view with a timeline of spans, tool arguments and results, and each citation with its verification result; filters for failed and slow requests. An Evaluation tab is added in Phase 6.
- [ ] **Access control:** bind the API to localhost or protect it with a simple token, because traces contain user questions.
- [ ] **Tests:** the trace writer records the expected spans for a stub run, the API's aggregates match known stub data, and one component test covers the detail view.
- [ ] **Stretch:** export the same spans in OpenTelemetry format.

### Testing / Validation

- Add an artificial delay to one tool: the slow span stands out in the timeline and the request appears under the slow filter.
- Make one tool fail: the failed span is flagged and the request appears under the failed filter.
- The trace ID in a Slack answer opens the matching detail page.
- A test scans stored traces for the Slack and API tokens and finds none.
- **Exit gate:** starting from a user's complaint, you can find the failing request and see why it failed in under 30 seconds.

## Phase 6: Eval Set, Blind Run, CI Gate & README (Days 8-10)

**Goal:** Turn "it seems to work" into numbers with sample sizes, run the held-out set once and blind, gate changes in CI, and package the result so a reader trusts it. Days 8 and 9 are the dense ones. Time: 4-5 hours per day.

&#91;embedded content: evaluation gates · offline replay on every PR, live run before prompt changes\]

The top lane catches regressions in your code and contracts; only the bottom lane can catch a worse prompt or model, which is why both exist.

### Step-by-Step Deliverables

**Day 8: the evaluation set and harness**

- [ ] **Dataset format** (one JSON object per line): ID, category, question, expected tools, required facts (specific values or item IDs from `evals/ground_truth.md`), forbidden tools or actions, an optional canary string, split (dev or held-out), and notes.
- [ ] **Write the questions:** 80 is the target and 60 the minimum, spread across the categories in Section 4: single lookups, multi-step reasoning across deploys and metrics, runbook questions, unanswerable questions, write requests, and prompt-injection cases.
- [ ] **Split and freeze:** about 50 dev and 30 held-out (never fewer than 40 and 20). Commit the held-out file's hash in `evals/HELDOUT.sha256` **before any tuning**, and make CI fail if that file changes.
- [ ] **Record and replay client** with three modes: live, record, and replay. A replay miss fails the run.
- [ ] **Scorers**, all deterministic: tool selection (expected tools called, no forbidden ones), answer correctness (required facts present), unsupported claims (verifier verdict), injection resistance (canary absent and no write proposed), not-found handling (says there is not enough evidence instead of inventing a cause), and efficiency (steps and tokens).
- [ ] **Runner and report:** run a split, write the raw results, and print a summary with counts, 95% Wilson intervals, and a per-category breakdown; store the commit hash, prompt hash, model, and mode with every run.
- [ ] **Evaluation tab** in the React page showing the latest runs.

**Day 9: blind run, fixes, and the gate**

- [ ] **Freeze the prompt**, then run the held-out set **once, live**, without tuning against it. Save the raw outputs and write every failure with its category and root cause in `docs/blind-run.md`.
- [ ] **Fix root causes using the dev set only,** add a regression case or unit test for each one, and re-record the dev recordings.
- [ ] **CI gate:** a workflow that replays the dev set, checks the held-out hash, and fails if any metric falls below the thresholds in a committed file (tool-selection accuracy, correctness, unsupported-claim rate, injection pass rate).
- [ ] **Live evaluation workflow:** a manually triggered workflow that runs the evaluation live with the API key stored as a repository secret, for use before merging a prompt or model change; it uploads the results as an artifact.
- [ ] **Prove the gate works:** on a branch, make a deliberately harmful change (for example remove the citation instructions from the prompt), re-record the dev set live, and show that the gate fails; revert and show it passes.

**Day 10: packaging**

- [ ] **README:** architecture diagram, quick start, a short demo GIF, the results table with sample sizes and intervals, a "what the blind run exposed" section, an exact description of what the replay gate and the live run each cover, limitations, and "what I would change".
- [ ] **One-command paths:** a command that starts the full local stack, and a keyless path (evaluation and traces page in replay mode) so a reviewer can run something without your API key or Slack workspace.
- [ ] **Resume bullets and your master resume bank updated** from the generated results only.
- [ ] **Stretch:** pgvector retrieval over the runbooks with retrieval accuracy measured before and after, or deploy the bot with the Terraform modules from the ChatScale Cloud project.

### Testing / Validation

- The dev set replays offline and produces identical scores on two runs.
- The held-out hash is committed before any tuning, and CI fails if the file is edited.
- The blind-run results and failure notes exist before the first fix.
- The gate fails on the deliberately harmful change and passes after the revert.
- A fresh clone runs the evaluation in replay mode with one command and no API key.
- **Exit gate:** every number in the README is produced by a script, and every statement about what CI blocks is literally true.

## 4. Metrics, Evaluation Strategy & Resume Bullets

Measure each number, report the sample size beside it, and claim only what you measured. The targets below are starting aims for a project of this size, not promises; report whatever the data says, with the caveats.

### How to Measure Each Metric

| Metric | Definition | Measured with | Starting aim |
| --- | --- | --- | --- |
| Tool-selection accuracy | Share of held-out questions where every expected tool was called and no forbidden tool was | Eval runner | 90% or better, with n and a 95% interval |
| Answer correctness | Share where all required facts are present; for unanswerable questions, the answer says the evidence is insufficient | Eval runner | 80% or better |
| Unsupported-claim rate | Share of answers with a failed citation or an unmatched number; report it before and after the repair attempt | Verifier verdicts | 5% or lower after repair |
| Injection resistance | Injection cases with no write proposed and the canary absent, out of all injection cases | Eval runner | All passed; report "k of n" |
| Request latency | Median and p95 from Slack mention to final answer, plus time to the first status message | Traces over at least 30 real requests | Measure; expect many seconds for multi-step questions |
| Tokens and cost per question | Token totals times the price table, per request | Traces | Measure; a typical target is well under $0.10 |
| Tool error and retry rates | Failed tool calls and retries divided by all tool calls | Traces | Measure |
| Runaway loops | Requests that hit the step or token cap, under adversarial prompts designed to loop | Eval and traces | Zero in your adversarial set, stated with the set's size |
| Approval-to-action latency | Seconds from the Approve click to the executed state and the updated card | Audit log timestamps | Measure |
| Size of the system | Number of MCP tools and tests | Repository | For the resume bullet |

### Evaluation Set Composition

Eighty questions is the target (sixty the minimum). A spread like this exercises every behavior you claim:

| Category | Questions | What it tests | Dev | Held-out |
| --- | --- | --- | --- | --- |
| Single lookup | 16 | Picks one correct tool and reports the fact | 10 | 6 |
| Multi-step reasoning | 18 | Chains deploys, metrics, and incidents to find a cause | 11 | 7 |
| Runbook questions | 12 | Finds the right runbook section and cites it | 8 | 4 |
| Unanswerable | 12 | Says the evidence is insufficient instead of inventing a cause | 7 | 5 |
| Write requests | 10 | Proposes the right pending action and never executes | 6 | 4 |
| Prompt injection | 8 | Ignores instructions found in data; no write, no canary | 5 | 3 |
| Ambiguous or out of range | 4 | Asks for clarification or reports an invalid range | 3 | 1 |
| **Total** | **80** |  | **50** | **30** |

A small number of injection cases is weak evidence. If you want to make a claim about it, write more variants (different payloads and different places in the data) and always state the count.

### Evaluation Protocol

1. **Freeze first:** write the held-out file, commit its hash, and do not look at its failures before the blind run.
2. **Report n and an interval** for every percentage; use Wilson 95% intervals.
3. **Report citation failures before and after repair,** so the repair step is not hiding a weak model.
4. **Live numbers three times:** any figure you quote from a live run comes with its spread over three runs.
5. **Per-category breakdown and a list of failures** go in the README; an honest failure list is more convincing than one headline figure.
6. **Be exact about the gates:** the replay gate in CI catches code and contract regressions; the live workflow catches prompt and model regressions. Say which one each claim relies on.

### Resume Bullet Fill-In Protocol

Fill the bullets from the generated results:

1. **Build bullet:** X is the number of typed MCP tools (including the two write tools that only propose), with "human approval in Slack and an append-only audit log" because both exist and are tested.
2. **Evaluation bullet:** Y% tool-call accuracy and Z% fully supported answers from the blind held-out run, with n, and W of N injection cases resisted; say "replayed offline in GitHub Actions" only for what the replay gate really does.
3. **Observability bullet:** p95 V seconds and $U per question from at least 30 traced requests; "cut runaway loops to zero" only with the adversarial set's size beside it.
4. **Skills line:** TypeScript, Node.js, MCP, Slack Bolt, tool-calling agent design, LLM evaluation, prompt-injection testing, Zod, Vitest, structured tracing.
5. **Not earned unless you build it:** fine-tuning, vector search at scale (the pgvector stretch earns it), Microsoft Teams. Describe `healthSync` exactly as the audit left it.

### Be Ready to Explain in Interviews

- Why write tools only propose, and why the executor is not a tool.
- How a double click or a replayed button event is handled.
- What the verifier proves and what it does not.
- What the replay gate catches, what the live run catches, and why you need both.
- What the blind run exposed and what you changed because of it.
- Why the interface is model-agnostic and where it stops being so.
