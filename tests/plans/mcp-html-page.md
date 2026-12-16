# Test plan: HTML page at GET /mcp

Unit-level tests drive the worker with a stubbed network, cache and clock. They live in `workers/`,
which is what CI runs (`node --test workers/*.test.mjs`).

- `page`: `workers/edge-router-worker.mcp-page.test.mjs`, run against both the source and the bundle
- `acceptance`: `workers/edge-router-worker.mcp-page-acceptance.test.mjs`, run against the source
- `catalog`: `workers/mcp-catalog.test.mjs`
- `bundle`: `workers/bundle-freshness.test.mjs`
- `origin-binding`: `workers/edge-router-worker.origin-binding.test.mjs`

| Criterion | Behaviour | Test |
|---|---|---|
| AC1 | Steps, every tool with its inputs, skills, no notice | `acceptance`: each tool is shown with its own description and its own inputs; `page`: a browser gets the steps... |
| AC2 | Response headers | `page`: the page is private, no-store... |
| AC3 | `/blog/mcp` | `page`: /blog/mcp reads its own manifest... |
| AC4 | HEAD | `page`: HEAD has GET's status...; `acceptance`: HEAD on the notice page... |
| AC5 | Exactly the served tools, no navigation tools | `page`: a browser gets the steps... |
| AC6 | JSON and event-stream replies | `page`: event-stream replies...; `catalog`: an event-stream reply (LF, CRLF, CR)... |
| AC7 | Skill name, description and text | `acceptance`: each public skill is shown under its URI name... |
| AC8 | No public skills | `page`: tools without any public skill... |
| AC9 | JSON for other `Accept` values | `page`: GET /mcp with Accept ...; `acceptance`: Accept ... does not name text/html |
| AC10 | `/mcp.json` | `page`: GET /mcp.json with Accept ... |
| AC11 | POST | `page`: POST /mcp is forwarded unchanged...; `acceptance`: POST /mcp still falls back... |
| AC12 | Manifest 404 | `page`: a manifest 404 leaves /mcp to the customer's site... |
| AC13, AC14, AC16, AC17 | Failures, then recovery | `page`: ...: notice page, nothing cached, then full recovery |
| AC15 | One shared deadline | `acceptance`: slow catalog calls share one deadline...; `page`: the catalog deadline is 3000 ms... and the stall cases |
| AC18, AC19 | 300 s cache | `acceptance`: a new tool is hidden at 299 s and shown at 300 s |
| AC20 | Site isolation | `acceptance`: two sites sharing one cache... |
| AC21 | Escaping | `page`: script tags in tool and skill text are escaped |
| AC22, AC23 | Builder parity and the ported reference cases | `page`, bundle run |
| AC24 | Version 0.16.0 | `origin-binding`: the health probe reports origin_binding: true... |
| AC25 | Fresh bundle | `bundle`: node build.mjs leaves src/ unchanged |

Edge cases beyond the criteria: switched-off, capture-only and refused installs; a query string; shell
characters in the path; a failing cache or unusable cache entry; an install with no site id; visitor
credentials never sent to the public MCP.

Not covered here: the live public MCP's reply format, a real Cloudflare runtime, and how the page looks in a
browser. To check the page by eye, serve the bundle with stubbed NORG endpoints and open `/mcp` once with a
working catalog and once with it failing.
