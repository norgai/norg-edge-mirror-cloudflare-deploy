# NORG Edge Router — Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/norgai/norg-edge-mirror-cloudflare-deploy)

This is the **no-token** way to install NORG's edge-mirroring worker on your
own Cloudflare zone. Click the button, answer two prompts, and the worker
deploys straight into **your own** Cloudflare account — NORG never receives
an API token, and never gets deploy access to anything in your account.

> **Installing in front of a Shopify storefront?** Follow
> [README.shopify.md](README.shopify.md) instead — same worker, same button,
> but the Shopify (Cloudflare O2O) setup has extra steps and two rules you
> must not break.

> **Not on Cloudflare?** The same router is ported to other CDNs — see
> [Other CDNs](#other-cdns) below.

If you'd rather NORG handle the deploy and keep it automatically up to date,
ask your NORG contact about the **API-token install** instead — see
[Trade-offs vs. the API-token install](#trade-offs-vs-the-api-token-install)
below for why that route exists.

---

## What this worker does

Installed on your zone at `{your-domain}/*`, it inspects every request and
decides who's asking:

| Visitor | What they get |
|---|---|
| A person in a browser | Your site, byte-for-byte unchanged (agent search, below, is the one exception) |
| Googlebot, Bingbot, and other web-index crawlers | Your site, byte-for-byte unchanged |
| An AI agent (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, …) asking for a page NORG has already rendered | The NORG render, fetched behind the scenes and served **at your own URL** — no redirect, the address bar never changes |
| An AI agent asking for a page NORG hasn't rendered yet | Your own page, stripped down to the token-dense facts, while NORG is asked in the background to render it properly |
| An AI agent whose source can't be verified (no published IP ranges, not Cloudflare-verified, e.g. DeepSeekBot) that NORG has explicitly opted in | The NORG render if one exists, otherwise your page unchanged — it never triggers a render, and its visits are reported separately from verified agents |

**Agent search.** `GET` and `QUERY /.well-known/search` are answered for every
caller. Your own reply wins when it is a `200` that is not HTML; otherwise NORG
searches your published pages (`X-Norg-Edge: search`, `503` if NORG cannot be
reached within 10 s). Turning agent search off for the site in NORG passes the
path straight to your origin, as capture-only mode does. If you added a
no-worker exclusion route under `/.well-known/`, search is off there.

Two rules are built into the worker and have no off switch:

1. **It must never break your site.** Every failure path — NORG's API down,
   its storage unreachable, a bug in the worker itself — falls back to your
   origin response, unmodified.
2. **Search engines always see exactly what humans see.** Serving Googlebot
   different content than a real visitor is cloaking and would put your search
   rankings at risk, so traditional search crawlers are always passed straight
   through, unconditionally.

---

## Before you start

- [ ] **Your domain is on Cloudflare and proxied (the orange cloud icon).** A
      grey-cloud (DNS-only) record never reaches Cloudflare's network, so the
      worker can never run. This is, by a wide margin, the most common reason
      an install "does nothing."
- [ ] **You have a Cloudflare account that can create Workers.** The free plan
      is enough to get started — read
      [The one caveat: the Workers free plan](#the-one-caveat-the-workers-free-plan)
      before pointing it at a high-traffic site.
- [ ] **You have a `SITE_ID` and a `NORG_SITE_KEY`.** NORG issues both when you
      register the site for edge routing. The key is shown to you **once** —
      NORG stores only a hash of it, so if you lose it, ask NORG to rotate it.
- [ ] **Know whether another Worker already serves this hostname.** Nothing
      here detects a conflict, but it is supported: bind your existing Worker
      as a Service Binding named `ORIGIN` and the router hands every non-agent
      request to it — see
      [Already have a Worker on this hostname?](#already-have-a-worker-on-this-hostname)
      and [Limitations](#limitations).

---

## Quick start

1. Click **Deploy to Cloudflare** above.
2. Sign in and authorize Cloudflare to fork this repository into your own
   GitHub/GitLab account (Cloudflare clones it — NORG is never involved in
   this step and receives nothing from it).
3. When prompted, fill in the two values from [Configuration](#configuration)
   below. Everything else has a sensible default baked into the worker.
4. Cloudflare builds and deploys the Worker into your account.
5. **Add the route manually** — see [next section](#manual-step-attach-the-route).
   This is the one step the button doesn't do for you.
6. Run the three checks in [Verifying the install](#verifying-the-install).

---

## Configuration

Cloudflare prompts for these during the button flow. Both are also editable
afterwards under **Workers & Pages → the worker → Settings → Variables**.

| Name | Kind | Example | Meaning |
|---|---|---|---|
| `SITE_ID` | Plain variable | `9f1c2e4a-…` | `edge_sites.id` — identifies this install to NORG |
| `NORG_SITE_KEY` | **Secret** — never a plain variable | `nek_live_…` | Per-site key authenticating this install to NORG's API. Also the credential for the health probe below. |

⚠️ **`NORG_SITE_KEY` must be set as an encrypted variable** (Settings →
Variables → *Add variable* → toggle **Encrypt**, or `wrangler secret put
NORG_SITE_KEY` from the CLI) — never pasted into `wrangler.jsonc`'s `vars`
block or committed anywhere. It is the one credential this install has, and
it is scoped to this site only.

### Advanced overrides

Everything below is baked into the worker as a default. Add one of these vars
**only** to change its default behaviour — most installs never touch this
table.

| Name | Default | Set it to… |
|---|---|---|
| `NORG_API_URL` | NORG's production API | Point the worker at a different NORG environment |
| `NORG_CONTENT_BASE` | NORG's edge-content service | Point at a different render source |
| `STRIP_FALLBACK_ENABLED` | `true` | `false` to disable the stripped-origin fallback on a render miss |
| `EDGE_DISABLED` | `false` | `true` to switch the worker off instantly without removing it (every request passes straight to your origin) |
| `LAZY_RENDER_ENABLED` | `true` | `false` to serve the stripped origin on a miss without asking NORG to render it |
| `CAPTURE_ONLY` | `false` | `true` for record-only: every visitor gets your site untouched, and AI-agent visits (plus people arriving from an AI answer, when NORG has that on) are reported to NORG after the response. NORG can also switch this on from its side |

There is no content-prefix or bucket-path variable — the worker authenticates
with `SITE_ID` + `NORG_SITE_KEY` and NORG resolves which content belongs to
your site entirely server-side. A misconfigured install cannot read another
site's content.

---

## Manual step: attach the route

The button deploys the script, but Cloudflare does **not** attach it to any
traffic automatically. Someone with access to the zone has to do this once:

**Workers & Pages → the worker → Settings → Domains & Routes → Add route**

```
Route:  your-domain.com/*
Zone:   your-domain.com
```

Use `{your-domain}/*`, not a narrower path — the worker is written to see
every request and pass through the ones it doesn't handle itself. Scoping the
route to a subtree means AI agents hitting anything outside that subtree get
the plain, un-mirrored origin.

---

## Verifying the install

Run these against a real page on your site (include the trailing slash if
your URLs use one).

### 1. An AI agent gets the NORG treatment

```bash
curl -sI -H "User-Agent: GPTBot" https://your-domain.com/some-page/ | grep -i x-norg-edge
```

| Result | Meaning |
|---|---|
| `X-Norg-Edge: mirror` | A NORG render exists and was served. Fully working. |
| `X-Norg-Edge: stripped` | Nothing rendered yet — your page was served stripped, and a render was requested. Re-check in a few minutes. |
| *(no header at all)* | The worker never saw the request — jump to [Troubleshooting](#troubleshooting). |

### 2. A normal visitor is untouched

```bash
curl -sI -A "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36" \
  https://your-domain.com/some-page/ | grep -i x-norg-edge
```

Expect **no output at all** — a real browser user-agent must get your
unmodified origin response, with no NORG headers added. Load the page in an
actual browser too; it should look identical to before the install.

### 3. Search engines are untouched

```bash
curl -sI -H "User-Agent: Googlebot/2.1 (+http://www.google.com/bot.html)" \
  https://your-domain.com/some-page/ | grep -i x-norg-edge
```

Expect **no output**, same as a browser. Googlebot, Bingbot, Applebot,
DuckDuckBot, Baiduspider, and YandexBot are always passed straight through.

### Optional: is the worker alive at all?

```bash
curl -s -H "x-norg-edge-check: <your-site-key>" https://your-domain.com/ | head -c 200
# {"site_id":"…","version":"1.0.0","disabled":false,…,"origin_binding":false,"ts":…}
```

A JSON response confirms the script is deployed, routed, and holding the
correct key. Omit the header and the same path behaves completely normally —
this can never shadow a real page on your site.

---

## If this route doesn't work out

If the button flow fails, your Cloudflare/GitHub setup can't support it, or
you get stuck on any step above, you don't need to debug it alone — fall back
to the **API-token install** instead. You give NORG a scoped Cloudflare API
token (Workers Scripts: Edit, Workers Routes: Edit, Zone WAF: Edit, Zone/DNS:
Read) and NORG deploys the worker, creates the route, and verifies the install
for you end to end — no manual route-attachment step, and you keep getting
worker updates automatically going forward. Full walkthrough, including how
to create the scoped token:
[app.norg.ai/help/cloudflare-worker](https://app.norg.ai/help/cloudflare-worker) —
see also [Trade-offs vs. the API-token install](#trade-offs-vs-the-api-token-install)
below, or ask your NORG contact to switch you to that route.

## Troubleshooting

**No `X-Norg-Edge` header for any user-agent, and the health probe returns
your own page instead of JSON**
The worker isn't running on that request. Check, in order of likelihood: the
DNS record is grey-clouded (must be proxied); the route was never added, or
was added narrower than `{your-domain}/*`; another Worker already owns
`{your-domain}/*` and wins on route precedence; the Worker was deployed into a
different Cloudflare account than the one that owns the zone.

**Health probe returns your page, but the Worker shows recent invocations in
its dashboard**
The probe header value doesn't match `NORG_SITE_KEY` — check for a trailing
space or a truncated paste when you set the secret.

**Health probe (or any request) returns HTTP 403 before your worker's own
logic runs**
Cloudflare evaluates **WAF Managed Rules** and **Bot Fight Mode** *before* a
Worker route fires, so a zone with either enabled can block the health probe
— and real agent traffic — before your code ever sees it. Ask your NORG
contact about the `waf_skip_rule` action, which creates a single scoped WAF
Custom Rule that only skips the managed WAF for known AI-agent user agents
plus the health probe carrying your exact site key — never a blanket
all-traffic skip. It needs a Cloudflare API token with **Zone → Zone WAF →
Edit**.

**Always `stripped`, never `mirror`**
Nothing has been rendered for that path yet. Renders run at low priority and
a first pass over a large site can take a while. If it persists more than a
day, check whether NORG's crawler can actually reach your origin at all — a
firewall or WAF silently challenging it means nothing will ever render. Ask
NORG to check the site's reachability status.

**Everything returns an error, humans included**
Check your Cloudflare Workers request usage first — see the free-plan caveat
below. To restore service immediately, set `EDGE_DISABLED` to `true`, or
remove the route; your origin is unaffected either way.

**`/mcp` or `/.well-known/mcp.json` returns your normal 404 page**
Same "not rendered yet" condition as above — it resolves the same way. Once
it is published, a browser opening `/mcp` gets a page with connection steps,
tools and skills; every other client gets the JSON manifest.

If you already have your own `/mcp` route, it keeps working: the worker falls
through to your origin whenever NORG has nothing published at that path. The
exception is a NORG error: until it clears, a browser opening `/mcp` sees
NORG's page with a notice instead of your route.

---

## The one caveat: the Workers free plan

The worker is written so that anything going wrong *inside* it falls back to
your origin. There is exactly one failure it cannot protect you from, because
it happens **before** the worker's own code runs at all.

**On the Cloudflare Workers free plan, an account is capped at 100,000 Worker
requests per day.** Once that's hit, Cloudflare stops invoking the Worker
entirely and returns its own error for every request matching the route.
Because the route is `{your-domain}/*`, that means **every request to your
site** — humans included — and the Worker's fall-back-to-origin logic never
gets the chance to run.

- Comfortably under ~100k requests/day account-wide, the free plan is fine.
- Anywhere near that limit, or on any site where an outage is unacceptable,
  move to **Workers Paid** (a small flat monthly fee) before adding the
  route — it removes the cliff entirely.
- The limit is your whole Cloudflare **account's** total Worker requests, so
  other Workers you run count against it too.

Two Cloudflare route settings shrink that risk a great deal. Neither changes
the Worker; both are made in the dashboard next to the route you attached.

- **Exclusion routes — keep asset traffic off the Worker.** A route can exist
  with **no** Worker attached, and a more specific route always beats a
  wildcard. Add one route per asset prefix with the Worker set to **None**
  (Workers Routes → Add route), e.g. `{your-domain}/static/*`,
  `{your-domain}/assets/*`, `{your-domain}/wp-content/*`: the Worker is never
  invoked for those requests, so they never count against the 100,000. On a
  typical site that is ~90% of all requests. Prefixes only — Cloudflare
  rejects `*.js`-style patterns — and never a path NORG itself serves
  (`/.well-known/mcp.json`, `/llms.txt`, `/llms-full.txt`, `/tree.json`,
  `/agents.md`,
  `/graph.jsonld`, `/openapi.json`, `/mcp`, `/sse`, `/.norg/*`, your agentic
  prefix `/ai/*`): a no-worker route there silently switches that surface
  off. The API-token install creates these for you; the button route can't.
- **Fail open — make a cap breach harmless.** Each route has a *request
  limit* mode, defaulting to *fail closed* (the error page above). Set your
  `{your-domain}/*` route to **fail open** (Workers & Pages → the Worker →
  Settings → Domains & Routes → the route) and exceeding the cap simply
  bypasses the Worker for the rest of the day — agents get your plain origin,
  humans notice nothing. Do it before adding the route.

If you ever need to stop the Worker in a hurry without touching the route,
set `EDGE_DISABLED` to `true` in its variables.

---

## Security and privacy

- **The Worker is a single self-contained file with zero imports and zero
  third-party dependencies.** What you deploy is exactly `src/edge-router-worker.js`
  in this repo — read it before you deploy it.
- **No NORG-internal credential of any kind is in this code.** The only secret
  the Worker holds is the `NORG_SITE_KEY` you configure yourself, scoped to
  this one site.
- **NORG never has deploy access to your Cloudflare account.** The button
  forks this repo into *your* account and Cloudflare's own CI/CD deploys it
  from there. NORG cannot push updates to it, cannot see your account, and
  cannot remove the Worker.
- **What leaves your Cloudflare account:** the `SITE_ID`, the classified
  visitor type (bot name / "human"), and the requested path, sent to NORG's
  API so it knows what to render next and can report you visit analytics.
  Full page content of *your own site* is never sent to NORG by this Worker —
  it only reads NORG's own previously-rendered pages back.

---

## Already have a Worker on this hostname?

Two set-ups put another Worker in front of the same hostname: a Worker on a
**Workers Custom Domain**, or a Worker on a **route** that this router's route
now takes over. In both cases a plain `fetch(request)` from this router goes to
the DNS origin and your Worker is never invoked — every visitor the router
passes through (which is nearly all of them) would silently lose whatever that
Worker does.

Bind that Worker as a **Service Binding named `ORIGIN`** and the router hands
every non-agent request to it directly — no second public hop, your Worker runs
exactly as before, and AI agents still get the NORG treatment. In
`wrangler.jsonc`:

```jsonc
"services": [
  { "binding": "ORIGIN", "service": "your-existing-worker" }
]
```

Or in the dashboard: **Settings → Bindings → Add → Service binding**, variable
name `ORIGIN`, pick your existing Worker. Nothing else changes; without the
binding the router keeps fetching the origin as it always has.

The health probe tells you which mode you are in: the JSON it returns carries
`"origin_binding": true` when the binding is attached. Step-by-step guide,
including moving a route from your Worker to this one:
<https://app.norg.ai/help/cloudflare-existing-worker-install>.

---

## Limitations

Installing this way trades NORG's ability to maintain the install for you
never having to hand over an API token. That trade is real:

- **A button install is a fork NORG cannot update.** Cloudflare deploys from
  the clone in *your* account. When NORG ships a Worker fix — a classification
  bug, a new bot-pattern shape, a safety fix — every button-installed site
  keeps running the old version until someone in your account redeploys it.
  Heartbeats report the deployed version, so NORG can *see* the drift and will
  email you about it, but cannot act on it directly.
- **NORG's only remote control is invalidating your Site Key.** Rotating or
  revoking it makes this Worker's calls back to NORG start failing — which,
  because every failure path here ends at your origin, degrades the install to
  "always serve origin." That's a safe stop, not an uninstall: the script
  keeps running and the route stays attached until you remove it.
- **There's no route-conflict detection.** If your zone already has a Worker
  on `{your-domain}/*`, Cloudflare's route precedence silently decides which
  one runs, and the other is never invoked. The fix is the `ORIGIN` Service
  Binding (see [Already have a Worker on this hostname?](#already-have-a-worker-on-this-hostname)),
  but **the Deploy button does not configure it** — you add the binding by
  hand after deploying. NORG's API-token install configures it for you.
- **Config drift is invisible from NORG's side.** Editing `NORG_CONTENT_BASE`
  or clearing `NORG_SITE_KEY` in your dashboard produces an install that looks
  deployed but serves nothing but your origin.

### Trade-offs vs. the API-token install

With a scoped Cloudflare API token, NORG can upload the script and create the
route itself. That keeps the update path open: a new Worker version reaches
your zone automatically, the route is created correctly and verified, and the
install can be genuinely paused or removed remotely by NORG on your request.

Use this button-based install when you'd rather not issue an API token —
just budget for redeploying it yourself when NORG tells you a new version is
available.

---

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # fill in NORG_SITE_KEY, add SITE_ID=... yourself, never commit this file
npm run dev                       # wrangler dev
```

`.dev.vars` is gitignored. Never put a real `NORG_SITE_KEY` in `wrangler.jsonc`
or any committed file — it belongs in `.dev.vars` locally, and as an
**encrypted** variable once deployed.

---

## Keeping this repo in sync with NORG's backend

**This repo is the source of truth for the worker.** `workers/edge-router-worker.js`
(+ `workers/lib/`) is the editable source; `src/edge-router-worker.js` is the
committed single-file build that the button deploys and that NORG's backend
pins and materialises for API-token installs.

If you're a NORG engineer changing the worker:

1. Edit `workers/edge-router-worker.js` (or `workers/lib/`) and bump
   `EDGE_SCRIPT_VERSION`.
2. `npm test` (node:test, nothing to install), then `npm run build` to
   regenerate `src/edge-router-worker.js` — commit it; CI fails on a stale
   bundle.
3. In `content-craft`: bump `EDGE_WORKER_VERSION` (backend setting) and the pin
   in `apps/api/app/services/edge_routing/edge_worker_pin.py` (this repo's
   commit SHA, the version, and the SHA-256 of `src/edge-router-worker.js`),
   then run `node infrastructure/cloudflare/sync-edge-router.mjs` to
   materialise the pinned bundle into `apps/api/app/assets/`.

Bump both version numbers together, or every already-installed site is told
forever that an update is available. `workers/lib/` is a copy of the shared
classification / R2-key modules NORG's own zone workers also use; a parity
test in `content-craft` pins the two copies against each other.

Customers on this install route do **not** receive worker updates
automatically — see [Limitations](#limitations) above.

---

## Other CDNs

This repo is the Cloudflare Worker. The other providers share its
provider-neutral core (`core/` + `workers/lib/`), so classification, the
entitlement gate, the strip and the telemetry contract stay identical
everywhere.

| CDN | Source | Install guide | Status |
|---|---|---|---|
| **Cloudflare** | This repo | this README | Production |
| **AWS CloudFront** (Lambda@Edge + CloudFront Functions) | [`feature/cloudfront-0.6.13`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/tree/feature/cloudfront-0.6.13) | [`aws/README.md`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/blob/feature/cloudfront-0.6.13/aws/README.md) | Available — attaches to an existing distribution, no DNS change |
| **Fastly Compute** | [`feature/fastly-0.2.1`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/tree/feature/fastly-0.2.1) | [`fastly/README.md`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/blob/feature/fastly-0.2.1/fastly/README.md) | Available — requires pointing DNS at Fastly |
| **Bunny Edge Scripting** | [`feature/bunny-0.2.1`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/tree/feature/bunny-0.2.1) | [`bunny/README.md`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/blob/feature/bunny-0.2.1/bunny/README.md) | Available — requires pointing DNS at Bunny |
| Akamai EdgeWorkers | [`feature/akamai-edgeworkers`](https://github.com/norgai/norg-edge-mirror-cloudflare-deploy/tree/feature/akamai-edgeworkers) | — | Branch reserved; no adapter yet |
| **Next.js and Vercel** | [`norg-edge-mirror-nextjs-deploy`](https://github.com/norgai/norg-edge-mirror-nextjs-deploy) | [`vercel/README.md`](https://github.com/norgai/norg-edge-mirror-nextjs-deploy/blob/main/vercel/README.md) | Available on npm as `@norg-ai/edge-router-vercel` |

The three rules in [What this worker does](#what-this-worker-does) hold on
every provider. What differs is what each platform can offer — bot
verification signals, where the code runs relative to the cache, rollback
speed — and each provider's README states its own differences from this
install up front. Read that section before installing on another CDN.

The public CloudFront architecture notes are at
[app.norg.ai/help/edge-routing-cloudfront](https://app.norg.ai/help/edge-routing-cloudfront).

---

## Support

Questions about your install, your Site ID/Key, or whether the API-token
route would suit you better — reach out to your NORG account contact.
