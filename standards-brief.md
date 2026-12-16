# Standards brief: norg-edge-mirror-cloudflare-deploy

**One CI job gates a pull request, and it runs in full on the story PR.** Nothing waits for a release bundle.
CI has no linter, formatter, typecheck, or size, complexity, duplication or comment check. Do not add one.
`main` had no branch protection or rules when this was written, so GitHub does not block a merge on a red check.

Read from `.github/workflows/ci.yml`, `build.mjs`, `package.json` and `README.md`. There is no `CLAUDE.md`,
`AGENTS.md`, `CONTRIBUTING.md`, `.agent-squad/stack.json` or lockfile.

## Gates for this change

**`story_pr`**

| Job (check-run name) | Workflow | Trigger | Path filter | What it runs |
|---|---|---|---|---|
| `Worker tests + bundle freshness` | `.github/workflows/ci.yml` | `pull_request` (any base branch) | every change, docs included | Node 22: `node --test workers/*.test.mjs`, then `node build.mjs`, then fails if `git status --porcelain -- src/` is not empty |

**`release_bundle`**: none.

The same job runs again on every push to `main`. Its time limit is 5 minutes.

## Hard limits

| Limit | Value |
|---|---|
| Function length (NLOC) | none configured |
| Complexity (CCN) | none configured |
| Docstrings / comments | none enforced |
| File size, line length, duplication, type strictness | none configured |
| Node version | 22 (CI `node-version`) |
| esbuild version | 0.25.5 (`ESBUILD_VERSION` in `build.mjs`) |

These limits are enforced, for every change:

- `src/edge-router-worker.js` must be byte-identical to a fresh `node build.mjs`.
- The bundle must pass `node --check`.
- The bundle must not contain any of these names, even in a string: `CRAWLER_EVENT_SECRET`, `WORKER_AUTH_SECRET`,
  `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `INTERNAL_API_KEY`, `EDGE_BUCKET`.
- The bundle must be import-free. The check is the regex `/^\s*import\s+.*\sfrom\s+['"]/m`, so a line of text in a
  template string that looks like an import also fails.

Test files have no different limits.

Existing style, not enforced: 2-space indent, double quotes, semicolons, JSDoc on functions, and comments that explain why.

## Branch governance

- The branch is cut from its PR base: `git config branch.<name>.norg-epic-base`, else `norg-release-base`, else `origin/main`.
- The PR targets the epic branch when `norg-epic-base` is set, else `main`. Rebase; never merge `main` in.
- CI runs no branch-root check, so the preflight has none.

## Known traps

- **`src/` is generated.** Edit `workers/`, run `npm run build`, and commit `src/` in the same change.
- **Build from the repo root.** esbuild writes module paths into bundle comments relative to the current folder, so
  building from anywhere else gives a different, stale bundle.
- **`npm run check` is not read-only.** It rewrites `src/`. Use the preflight to check without changing files.
- **CI only finds tests at `workers/*.test.mjs`.** A test in `workers/lib/` or `tests/` never runs.
- **Use Node 22.** On the host where this was written, the default `node` (Homebrew) failed to start because a library
  was missing, and only Node 24 was installed under nvm. Install 22 once, then activate it in each shell:
  ```bash
  bash -c '. ~/.nvm/nvm.sh --no-use; nvm install 22'
  export PATH="$(ls -td "$HOME"/.nvm/versions/node/v22.*/bin | head -1):$PATH"
  ```
- **No install step is needed.** Tests use only `node:test` and `node:assert`; `npx` fetches the pinned esbuild.
  `npm install` would create an untracked `package-lock.json`, and the preflight then fails on a dirty tree.
- **The first build needs network access** so `npx` can download esbuild.
- **A version bump touches several files.** `EDGE_SCRIPT_VERSION` in `workers/edge-router-worker.js`, the rebuilt
  `src/`, the sample output in `README.md`, and the assertion in `workers/edge-router-worker.origin-binding.test.mjs`.
- **The repo is public.** No secrets, internal hostnames, customer data or internal ticket ids in code, comments or commits.
- **The bundle runs in customers' Cloudflare accounts.** Keep `workers/lib/` modules free of package imports.

## Preflight

Commit first: the script reads committed files and fails on a dirty tree. It changes no tracked file.

1. After each committed piece of work: `PREFLIGHT_FAST=1 bash standards-preflight.sh`
2. Before you finish: `bash standards-preflight.sh`. Repeat until it exits 0.

| Check | Fails when |
|---|---|
| `dirty-tree` | there is uncommitted or untracked work |
| `diff-base` | the PR base cannot be resolved (run `git fetch origin`); prints a line only on failure |
| `toolchain-node` | the Node version is not the one `ci.yml` pins |
| `build` | `node build.mjs` fails, including its name, import and syntax guards |
| `bundle-fresh` | committed `src/` differs from a fresh build |
| `read-only` | the preflight itself changed a file |

Both commands run the same checks today, because every static check here takes seconds.

**The preflight does not run the tests.** CI runs them on every PR. Run them yourself, with Node 22 active:

```bash
node --test workers/*.test.mjs
```

There is no formatter to run before measuring, and no typecheck policy to apply.
