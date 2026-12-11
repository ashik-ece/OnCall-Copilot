# Blind run

**Status: not run.** It needs a model API key. There are no model results for the held-out set, and
nothing in this repository should be read as one.

The blind run scores the model once on the 30 held-out questions, which nothing has been tuned against.

## Before running

1. Finish tuning on the dev set. Never look for fixes in held-out results first.
2. Commit everything, so the saved result names a clean commit.
3. Set `ANTHROPIC_API_KEY` in `.env`, on a key with a spend limit.

## Run it once

```sh
npm run db:setup
npm run eval -- --split heldout --mode live --blind-run
cp evals/results/<the file it names> docs/blind-run-result.json
```

Commit the result file before changing anything.

## Record every failure

One row per failed case, with the root cause (prompt, tool, data, verifier or question).

| Case | Category | What happened | Root cause |
| ---- | -------- | ------------- | ---------- |
|      |          |               |            |

## Then

Fix root causes using the dev set only. Add a dev case or a unit test for each, and re-record the dev
set. The number to report is the one from the blind run; later fixes were validated on dev, so say so.

## Limits of this held-out set

The questions were written by the same author as the system prompt, after the prompt was written. A
blind run checks against later tuning, not against that author's assumptions. For a stronger test,
have someone else write 30 questions before anyone tunes, and replace the file and its hash in one
deliberate commit; the CI gate will report the rewrite, so change that check in the same commit and
say why.
