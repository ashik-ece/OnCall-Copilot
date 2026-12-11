# Contributing

Set the project up as described under [Local development](README.md#local-development).

## Branches

- `main` holds releases. `dev` is where work comes together.
- Start each task on its own branch from `dev`, and open a pull request back into `dev`.
- `main` is updated from `dev` when a release is ready.

## Before opening a pull request

```sh
docker compose up -d db     # the tests need Postgres
npm run check               # lint, format, types, tests
npm run build:web
npm run secrets:scan
npm run db:setup && npm run eval:gate
```

CI runs the same checks and also starts the Docker stack from a fresh clone.

## Rules that protect the project's claims

- **Writes stay propose-only.** No tool may execute a change.
- **Never edit `evals/heldout.jsonl`,** and never tune against its results.
- **A prompt, tool or model change** needs a live evaluation run before it is merged, and new
  recordings once the repository holds them.
- **Quote only measured numbers,** from saved run files, with the sample size.
- **No secrets in the repository.** `.env.example` lists variable names only.

Record design choices and their tradeoffs in [docs/decisions.md](docs/decisions.md).
