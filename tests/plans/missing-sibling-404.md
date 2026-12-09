# Test plan: 404 for a missing index.md / index.json / index.jsonld

Unit-level tests drive the worker with a stubbed `fetch` (no network). They live in `workers/`,
which is what CI runs (`node --test workers/*.test.mjs`). `siblings` below means
`workers/edge-router-worker.siblings.test.mjs`.

| Behaviour | Test (in `siblings`) |
|---|---|
| Verified agent, missing file, HTML origin: non-cacheable 404 | a verified agent gets a non-cacheable 404 for each missing sibling |
| `?agent=true`, unverified-divert agent, HTML 404 origin | ?agent=true, divert_unverified and an HTML 404 origin also give the 404 |
| File exists in storage | an agent still gets a sibling that exists in R2 |
| Origin's own non-HTML response | an agent gets the origin's own non-HTML response unchanged |
| Non-agents unchanged | non-agents get the origin response unchanged |
| Storage error, redirect, 403, 5xx | an unconfirmed R2 miss or another origin status never gives the 404 |
| Origin probe fails | a failed origin probe never gives the 404 |
| HEAD | an agent HEAD reports the same status...; other HEAD requests still go to the origin...; HEAD honours ?agent=true and the per-page skip |
| Other siblings, discovery, skipped, unentitled | unlisted siblings, discovery files, skipped pages and unentitled installs are unchanged |
| Content-Type spelling | a mixed-case HTML content type with a charset still gives the 404 |

Reported version: `workers/edge-router-worker.origin-binding.test.mjs`.
