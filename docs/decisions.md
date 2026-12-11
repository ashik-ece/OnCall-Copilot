# Decisions

Newest decisions are added to the section they belong to. [The blueprint](blueprint.md) is the plan; this file records what was chosen and where the build departs from it.

## Model and provider

- **Pinned model:** `claude-opus-5-5` (the `MODEL` variable). It is the current default Claude model. `claude-sonnet-5-5` costs about half as much; switching is a one-line config change, followed by a new live run before trusting it.
- **Effort:** `medium`, set explicitly. Thinking is always on for this model.
- **Refusal fallbacks:** on (`REFUSAL_FALLBACKS`). If the model declines a request, the API retries it on another model. Every trace records the model that actually answered.
- **Departure from the blueprint:** it asks for a low temperature to control variance. This model rejects sampling parameters, so there is no temperature setting. Variance is handled by running live numbers three times and reporting the spread.
- **Departure:** forced tool choice is also rejected, so `submit_answer` is required by the system prompt plus one nudge, not by the API.

## Slack scopes

| Scope | Why |
| --- | --- |
| `app_mentions:read` | Receive mentions |
| `commands` | The `/oncall` slash command |
| `chat:write` | Post answers, status updates and approval cards |
| `connections:write` (app-level token) | Socket Mode, so no public URL is needed |

No history scopes: follow-up context in a thread comes from the database.

## MCP transport

stdio. The agent starts the server as a child process, and the same command works from any local MCP client or inspector. Streamable HTTP is not built.

## healthSync audit (Day 1)

Checked on 2026-12-10 against a copy of the code without its secrets or data: 8 of 8 tests pass and the typecheck is clean.

| README claim | Code | Result |
| --- | --- | --- |
| Hevy workouts into SQLite, served over MCP | `sync.ts`, `db.ts`, `server.ts` | Matches |
| HealthifyMe nutrition not implemented | No such code | Matches (already disclosed) |
| Uses Hevy's private API | `hevy.ts` | Matches (already disclosed) |
| Five tools | Five `registerTool` calls | Matches |
| Listens on 127.0.0.1:8787, syncs every 15 minutes | `main.ts`, `config.ts` | Matches |
| Only Anthropic addresses plus the secret path | `server.ts` | Matches; relies on the tunnel appending `X-Forwarded-For` |
| Blocked requests are logged to `data/server.log` | The server only writes to the console | **Was wrong.** README fixed |
| Setup instructions | Uses `pbpaste` and Node's built-in SQLite | **Missing** macOS and Node 24 requirements. README fixed |

**Decision:** worth a one-line resume mention ("MCP server that serves my Hevy training history to Claude"). No GitHub pin for now: the project is not on GitHub, depends on a private API and implements one of its two intended sources.

## Database (Phase 2)

- **Fixed clock.** The synthetic world ends at `2026-11-20T12:00:00Z` (`SIM_NOW`). The blueprint did not set one; without it "recent deploys" has no meaning and recorded runs cannot be replayed.
- **Three database roles.** The owner runs migrations and seeding. `copilot_app` runs the bot and approvals. `copilot_mcp` runs the tool server the model drives: it can read incident data and insert a `pending` action, and has no update or delete anywhere.
- **Audit by trigger.** The database writes an audit row for every state change of a pending action, and rejects transitions that are not part of the state machine. The blueprint puts this in the approval service; in the database it cannot be skipped.

## Agent and verifier (Phase 3)

- **What the verifier checks:** every citation names an item returned in this request, and every number, time, date, version and record ID in the answer appears in the cited items. Rounding a decimal to fewer places is accepted. Numbers written as words are not checked.
- **Derived numbers are rejected on purpose.** A correct difference or ratio is not in any tool result, so the system prompt tells the model to quote values instead of calculating. If the live runs show this pushing the unsupported-claim rate up, add the derived value to a tool's output rather than loosening the check.
- **Echoing the question:** times, dates and IDs from the question are allowed. Plain quantities from the question are allowed only when the answer says the evidence is insufficient.
- **An unverified draft is never shown.** After one failed repair the user sees which evidence holds up and which values failed.
- **Second adapter:** a deterministic scripted provider. No second vendor is wired up.

## Slack (Phase 4, reading)

- Follow-ups in a thread get the last 4 questions and answers from the database, so the app needs no history scopes.
- Link unfurling is off, and all model, record and user text is escaped, so an answer cannot ping a channel or hide a link.
- A slash command has no message of its own, so the bot's reply repeats the question.

## Approvals (Phase 4, writing)

- **Approve and execute happen in one transaction.** An action is never left `approved` but not executed. If execution fails it stays `pending` and the failure is audited.
- **Three layers against double execution:** a row lock on the action, a compare-and-set from the expected state, and a database trigger that refuses any other transition.
- **A rollback proposed against a version that is no longer running is expired, not executed.** The approver agreed to "from X to Y".
- **Self-approval is blocked** unless `ALLOW_SELF_APPROVAL=true`, which exists for solo demos. A requester on the roster can still reject their own request.
- **The roster lives in the database**, loaded by `db:setup` from `ONCALL_SLACK_USER_IDS` or added with `db:roster`. The bot cannot remove anyone.
- **The approval card is drawn from the stored action**, with arguments shown as literal text, never from the model's wording.

## Tracing and the read API (Phase 5)

- **Traces live in Postgres**, not in a tracing service, so one query joins a request to its pending actions. OpenTelemetry export (the stretch item) is not built.
- **Latency** runs from the moment the bot receives the message to the moment the answer is ready to post. The final Slack update is not included.
- **Approval-to-action latency** is in the bot log (`action executed`, with `ms`). The audit rows for approval and execution share one transaction, so their timestamps cannot measure it.
- **Stored text is redacted and truncated** (arguments at 4,000 characters, results at 8,000), with the original size recorded.
- **Recording never fails a request.** A write error is logged and the answer still goes out.
- **"Failed" means** the request ended badly (error, unverified, budget, refused) or a model or tool call inside it failed. An answer that was repaired and then passed is not a failure.
- **Access:** loopback by default, a bearer token otherwise, a Host-header check against DNS rebinding, and a read-only database session.
- **The MCP role cannot read traces**, so the model cannot see other people's questions.
- **The page is a static Vite build served by the same process as the API.** No router, chart or component library: the timeline is positioned divs, and the three step colors are checked for color-vision deficiency in light and dark.

## Evaluation (Phase 6)

- **80 questions, split before any tuning:** 50 for development, 30 held out. The held-out file is frozen by `evals/HELDOUT.sha256`; the harness and a test both refuse a changed file.
- **The held-out set is not independent.** Its questions were written by the same author as the system prompt, after the prompt was written. A blind run on it checks against later tuning, not against that author's assumptions. Questions written by someone else would be a stronger test.
- **Four modes.** `reference` plays a hand-written solution per question and needs no model: it checks the data, tools, verifier and scorers, and says nothing about a model. `record` and `replay` store and reuse real responses. `live` calls the model.
- **Replay is keyed on the whole request** (prompt, tool definitions, messages and tool results). Any change is a miss, and a miss stops the run instead of being scored. Random pending-action IDs are replaced by placeholders so write cases replay.
- **The held-out set is never recorded**, and a live held-out run has to be asked for with `--blind-run`.
- **Every score is code.** Fact matching looks for whole values ("9.4" is not found in "19.4"), so it can reject a right answer that words a fact differently. Read the failed cases before trusting a correctness number.
- **Intervals are 95% Wilson**, which stay sensible near 0% and 100% and on groups as small as three.
- **A run records** the commit (marked `+dirty` if the tree had changes), prompt hash, question-file hash, model and mode.
- **Evaluation requests are stored as traces** but left out of the traces list and totals.
- **Run against a freshly seeded database.** Approving a pending action changes the world the questions describe.

## The CI gate

- **What runs on every pull request** (job `eval-gate`): the dev set against `evals/thresholds.json`, and a check that the held-out hash matches the file and was never rewritten. No model is called.
- **Without recordings it scores the hand-written solutions only.** That catches regressions in tools, seed data, the verifier, the agent loop and the scorers. It cannot catch anything about a model or the system prompt, and its output says so.
- **With recordings** it also replays them. A changed prompt, tool definition, model or effort is a miss and fails the job, which forces a deliberate re-record; the re-recorded scores must then meet the thresholds. Set `requireRecordings` to `true` once they are committed, so deleting them fails the job.
- **What a replay still cannot catch:** the model behaving differently today. That is the manual **Live evaluation** workflow's job.
- **A failing job does not by itself stop a merge.** That needs branch protection requiring the check, which is not configured here.
- **Shown to fail:** [pull request 12](https://github.com/ashik-ece/OnCall-Copilot/pull/12) made `list_deploys` return the oldest deploys first; `eval-gate` failed and it was closed unmerged. The blueprint's proof with a damaged system prompt needs recordings, so it has not been done.

## Packaging

- **`docker compose up --build` needs no keys.** It seeds, scores the development set offline and serves the page. The Slack bot is behind the `slack` profile because it needs tokens.
- **Only `setup` gets the database owner's password.** The other services run as the two restricted roles.
- **The page is published on the host's loopback interface only,** which is why the container may listen on all of its own without a token.
- **The README quotes no model numbers,** because no run against a model has happened. Fill its results table from saved run files only.
