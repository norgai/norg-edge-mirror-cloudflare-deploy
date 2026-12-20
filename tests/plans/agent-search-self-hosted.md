# Test plan: /.well-known/search on self-hosted domains (1.0.0)

Tests: `workers/edge-router-worker.agent-search.test.mjs` (`node --test workers/*.test.mjs`).

- Origin 200 non-HTML wins; 404, error status, HTML catch-all and network failure go to NORG.
- Upstream carries the public host and query, per-site headers, and no cookies; no edge event is sent.
- QUERY body reaches origin probe and NORG; QUERY elsewhere passes through.
- `agent_search.enabled=false` passes through.
- API status and Retry-After kept; unreachable API answers 503.

Not covered: a live Cloudflare zone (QUERY method, streamed body), and the 10 s timer itself.
