/**
 * Edge-router worker — per-page sibling serving (MIRROR 03).
 *
 * Integration-level coverage that the worker, when serving a NORG-mirrored
 * sibling to a diverted agent, applies the ALTERNATE_FORMAT canonical Link +
 * X-Robots-Tag: noindex treatment (AC3) and exempts /mcp.json (AC3), and that
 * /.well-known/mcp.json is served from NORG to an unclassified caller instead
 * of falling through to origin (AC5). Drives __test_handleRequest with a
 * stubbed fetch (NORG bot-patterns + R2 content), mirroring the harness in
 * edge-router-worker.pipeline.test.mjs.
 *
 * Run with: node --test edge-router-worker.siblings.test.mjs
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

let moduleCounter = 0;
let handleRequest;

async function loadColdIsolate() {
  moduleCounter += 1;
  const mod = await import(`./edge-router-worker.js?sib=${moduleCounter}`);
  return mod.__test_handleRequest;
}

const env = {
  SITE_ID: "site-123",
  NORG_API_URL: "https://api.norg.test",
  NORG_CONTENT_BASE: "https://r2.norg.test",
  NORG_SITE_KEY: "nek_live_secret",
  STRIP_FALLBACK_ENABLED: "true",
};

const GPTBOT = "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)";
const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120";
const VERIFIED_CF = { verifiedBotCategory: "AI Crawler" };

let calls;
let waitUntilTasks;

const ctx = { waitUntil: (p) => waitUntilTasks.push(p) };

class FakeCache {
  constructor() {
    this.store = new Map();
  }
  async match(req) {
    const body = this.store.get(req.url);
    return body === undefined ? undefined : { json: async () => JSON.parse(body) };
  }
  async put(req, res) {
    this.store.set(req.url, await res.text());
  }
  async delete(req) {
    return this.store.delete(req.url);
  }
}

class FakeHTMLRewriter {
  on() {
    return this;
  }
  transform(response) {
    return response;
  }
}

async function drain() {
  await Promise.allSettled(waitUntilTasks);
}

function installFetch(routes) {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push({ url, init });
    for (const [match, handler] of routes) {
      if (url.includes(match)) return handler(url, init);
    }
    return new Response("origin body", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  };
}

/** NORG bot-patterns feed: gptbot -> divert (so a GPTBot hit is mirrored). */
function patternsRoute() {
  return [
    "/api/v1/edge/bot-patterns",
    async () =>
      new Response(
        JSON.stringify({
          patterns: [
            {
              pattern: "gptbot",
              company: "openai",
              purpose: "training",
              serving_policy: "divert",
            },
          ],
          cache_ttl: 3600,
          cidr_ranges: {},
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  ];
}

/** R2 content: answers any mirror key; content-type keyed off the extension. */
function contentRoute() {
  return [
    "r2.norg.test",
    async (url) => {
      const ct = url.endsWith(".md")
        ? "text/markdown; charset=utf-8"
        : url.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "text/html; charset=utf-8";
      return new Response("body", { status: 200, headers: { "content-type": ct } });
    },
  ];
}

function req(path, userAgent = GPTBOT) {
  const r = new Request(`https://customer.com${path}`, {
    headers: { "user-agent": userAgent },
  });
  r.cf = VERIFIED_CF;
  return r;
}

beforeEach(async () => {
  calls = [];
  waitUntilTasks = [];
  globalThis.caches = { default: new FakeCache() };
  globalThis.HTMLRewriter = FakeHTMLRewriter;
  handleRequest = await loadColdIsolate();
  installFetch([patternsRoute(), contentRoute()]);
});

// AC3: "/page.md ... served ... with Link rel=canonical to the clean page URL
// and X-Robots-Tag: noindex."
test("AC3: a served .md sibling carries canonical Link + noindex", async () => {
  const response = await handleRequest(req("/about/index.md"), env, ctx);
  await drain();
  // Served from the NORG mirror, not the origin.
  assert.equal(response.headers.get("X-Norg-Edge"), "mirror");
  // Canonical points at the clean customer page URL (index.{ext} -> directory).
  assert.equal(
    response.headers.get("Link"),
    '<https://customer.com/about/>; rel="canonical"',
  );
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex");
});

// AC3: "/page.json" behaves like /page.md.
test("AC3: a served .json sibling carries canonical Link + noindex", async () => {
  const response = await handleRequest(req("/about/index.json"), env, ctx);
  await drain();
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(
    response.headers.get("Link"),
    '<https://customer.com/about/>; rel="canonical"',
  );
});

// AC3: "/mcp.json ... exempt from that header treatment (tests mirror the
// r2-proxy exclusions)."
test("AC3: a served per-page mcp.json is EXEMPT from canonical/noindex", async () => {
  const response = await handleRequest(req("/about/mcp.json"), env, ctx);
  await drain();
  // Since 0.11.8 the MCP branch claims every "*/mcp.json", so this manifest is
  // served by handleMcp rather than the sibling mirror. That is the point of
  // the change: the mirror only answers a CLASSIFIED agent (this helper
  // defaults to GPTBot), so an ordinary visitor used to fall through to the
  // origin and 404. The object served is the same one, from the same NORG
  // render namespace — only the branch that serves it moved.
  assert.equal(response.headers.get("X-Norg-Edge"), "mcp"); // still served
  const norgHit = calls.find((c) => c.url.includes("/about/mcp.json"));
  assert.ok(
    norgHit && norgHit.url.startsWith("https://r2.norg.test/site-123/"),
    "per-page manifest still fetched from the NORG content stem",
  );
  // The AC itself is unchanged: the manifest carries neither header.
  assert.equal(response.headers.get("X-Robots-Tag"), null);
  assert.equal(response.headers.get("Link"), null);
});

// AC5: "/.well-known/mcp.json is served to an unclassified caller with the
// site-level manifest instead of falling through to origin."
test("AC5: /.well-known/mcp.json is served from NORG to an unclassified caller", async () => {
  const response = await handleRequest(
    req("/.well-known/mcp.json", BROWSER),
    env,
    ctx,
  );
  await drain();
  // Served by the MCP branch (handleMcp) from NORG, not the origin passthrough.
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Norg-Edge"), "mcp");
  // It reached the NORG content stem for the well-known key, not the origin.
  const norgHit = calls.find((c) => c.url.includes("/.well-known/mcp.json"));
  assert.ok(
    norgHit && norgHit.url.startsWith("https://r2.norg.test/site-123/"),
    "well-known manifest fetched from the NORG content stem",
  );
  // AC5 exemption parity: the manifest itself carries no noindex.
  assert.equal(response.headers.get("X-Robots-Tag"), null);
});

// ---------------------------------------------------------------------------
// Sibling artifacts are advertised in mcp.json by absolute URL, so an MCP
// client fetching one is an ordinary unclassified caller — not a UA-and-IP
// verified bot. Before this branch existed webmcp.js and index.pdf were
// answered by the static-asset floor and the rest never left the agent path,
// so every advertised alternate 404'd at the customer's origin.
// ---------------------------------------------------------------------------
test("webmcp.js is served from NORG to an unclassified caller", async () => {
  const response = await handleRequest(req("/about/webmcp.js", BROWSER), env, ctx);
  await drain();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Norg-Edge"), "mirror");
  assert.ok(
    calls.some((c) => c.url === "https://r2.norg.test/site-123/about/webmcp.js"),
    "webmcp.js must be read from the NORG content stem",
  );
});

test("index.pdf clears the static-asset floor and is served from NORG", async () => {
  const response = await handleRequest(req("/about/index.pdf", BROWSER), env, ctx);
  await drain();

  assert.equal(response.headers.get("X-Norg-Edge"), "mirror");
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex");
});

test("the customer's own file at a sibling path wins over the NORG copy", async () => {
  installFetch([
    patternsRoute(),
    contentRoute(),
    [
      "customer.com/about/index.json",
      async () =>
        new Response("customer body", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ],
  ]);

  const response = await handleRequest(req("/about/index.json", BROWSER), env, ctx);
  await drain();

  assert.equal(await response.text(), "customer body");
  assert.equal(response.headers.get("X-Norg-Edge"), null);
});

test("an unpublished sibling falls through to the customer's origin", async () => {
  installFetch([
    patternsRoute(),
    ["r2.norg.test", async () => new Response("nope", { status: 404 })],
  ]);

  const response = await handleRequest(req("/about/webmcp.js", BROWSER), env, ctx);
  await drain();

  assert.equal(await response.text(), "origin body");
  assert.equal(response.headers.get("X-Norg-Edge"), null);
});

// ---------------------------------------------------------------------------
// A missing index.md/.json/.jsonld is a 404 for agents, not the SPA shell.
// ---------------------------------------------------------------------------
const DEEPSEEK = "Mozilla/5.0 (compatible; DeepSeekBot/1.0)";
const CLAUDEBOT = "Mozilla/5.0 (compatible; ClaudeBot/1.0)";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1)";

function policyRoute(extra = {}, status = 200) {
  const pattern = (name, policy) => ({
    pattern: name,
    company: name,
    purpose: "training",
    serving_policy: policy,
  });
  return [
    "/api/v1/edge/bot-patterns",
    async () =>
      new Response(
        JSON.stringify({
          patterns: [
            pattern("gptbot", "divert"),
            pattern("deepseekbot", "divert_unverified"),
            pattern("claudebot", "never_divert"),
          ],
          cache_ttl: 3600,
          cidr_ranges: {},
          ...extra,
        }),
        { status, headers: { "content-type": "application/json" } },
      ),
  ];
}

const reply = (body, status, type) => async () =>
  new Response(body, { status, headers: { "content-type": type } });
const r2Miss = ["r2.norg.test", reply("nope", 404, "text/plain")];
const originRoute = (status, type, body = "origin body") => [
  "customer.com",
  reply(body, status, type),
];

async function get(path, userAgent = GPTBOT) {
  const response = await handleRequest(req(path, userAgent), env, ctx);
  await drain();
  return response;
}

async function assertOrigin(response, status = 200, label = "") {
  assert.equal(response.status, status, label);
  assert.equal(response.headers.get("X-Norg-Edge"), null, label);
  assert.equal(await response.text(), "origin body", label);
}

test("a verified agent gets a non-cacheable 404 for each missing sibling", async () => {
  // spec: a missing file with an SPA origin is a 404, not cacheable, with no redirect.
  installFetch([policyRoute(), r2Miss]);
  for (const path of ["/pricing/index.md", "/pricing/index.json", "/pricing/index.jsonld", "/index.md"]) {
    const response = await get(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("X-Norg-Edge"), "not-found");
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("CDN-Cache-Control"), "private, no-store");
    assert.equal(response.headers.get("Location"), null);
    assert.equal(await response.text(), "Not found");
  }
});

test("?agent=true, divert_unverified and an HTML 404 origin also give the 404", async () => {
  // spec: ?agent=true and divert_unverified callers are agents; HTML 404 counts too.
  installFetch([policyRoute(), r2Miss]);
  assert.equal((await get("/pricing/index.md?agent=true", BROWSER)).status, 404);
  assert.equal((await get("/pricing/index.md", DEEPSEEK)).headers.get("X-Norg-Edge"), "not-found");
  installFetch([policyRoute(), r2Miss, originRoute(404, "text/html")]);
  assert.equal((await get("/pricing/index.md")).headers.get("X-Norg-Edge"), "not-found");
});

test("an agent still gets a sibling that exists in R2", async () => {
  // spec: a file that exists in R2 is served with 200 and its own body.
  const response = await get("/pricing/index.md");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "body");
});

test("an agent gets the origin's own non-HTML response unchanged", async () => {
  // spec: a genuine non-HTML origin response passes through.
  installFetch([policyRoute(), r2Miss, originRoute(200, "text/markdown")]);
  await assertOrigin(await get("/pricing/index.md"));
  installFetch([policyRoute(), r2Miss, originRoute(404, "application/json")]);
  await assertOrigin(await get("/pricing/index.json"), 404);
});

test("non-agents get the origin response unchanged", async () => {
  // spec: non-agents and search engines see unchanged origin behaviour.
  installFetch([policyRoute(), r2Miss]);
  await assertOrigin(await get("/pricing/index.md", BROWSER), 200, "browser");
  await assertOrigin(await get("/pricing/index.md", CLAUDEBOT), 200, "never_divert");
  await assertOrigin(await get("/pricing/index.md?agent=true", GOOGLEBOT), 200, "search engine");
  const unverified = req("/pricing/index.md");
  unverified.cf = {};
  await assertOrigin(await handleRequest(unverified, env, ctx), 200, "unverified source");
});

test("an unconfirmed R2 miss or another origin status never gives the 404", async () => {
  // spec: only a confirmed miss with HTML 200 or 404 gives the worker 404.
  installFetch([policyRoute(), ["r2.norg.test", reply("err", 500, "text/plain")]]);
  await assertOrigin(await get("/pricing/index.md"));
  const throws = async () => {
    throw new Error("timeout");
  };
  installFetch([policyRoute(), ["r2.norg.test", throws]]);
  await assertOrigin(await get("/pricing/index.md"));
  for (const status of [301, 403, 500, 503]) {
    installFetch([policyRoute(), r2Miss, originRoute(status, "text/html")]);
    await assertOrigin(await get("/pricing/index.md"), status, `origin ${status}`);
  }
});

test("a failed origin probe never gives the 404", async () => {
  // spec: with no origin response to judge, behaviour is unchanged.
  let probes = 0;
  const flaky = async () => {
    probes += 1;
    if (probes === 1) throw new Error("origin down");
    return new Response("origin body", { status: 200, headers: { "content-type": "text/html" } });
  };
  installFetch([policyRoute(), r2Miss, ["customer.com", flaky]]);
  await assertOrigin(await get("/pricing/index.md"));
});

test("unlisted siblings, discovery files, skipped pages and unentitled installs are unchanged", async () => {
  // spec: only index.md, index.json and index.jsonld change.
  installFetch([policyRoute({ skip_paths: ["/about"] }), r2Miss]);
  for (const path of ["/pricing/webmcp.js", "/pricing/index.pdf", "/pricing/index.openai.json", "/llms.txt", "/about/index.md"]) {
    await assertOrigin(await get(path), 200, path);
  }
  handleRequest = await loadColdIsolate();
  globalThis.caches = { default: new FakeCache() };
  installFetch([policyRoute({}, 401), r2Miss]);
  await assertOrigin(await get("/pricing/index.md"), 200, "unentitled");
});

// HEAD goes through the entry point, which is what strips the body.
async function head(path, userAgent = GPTBOT, extraEnv = {}) {
  const { default: worker } = await import(`./edge-router-worker.js?head=${(moduleCounter += 1)}`);
  const request = new Request(`https://customer.com${path}`, {
    method: "HEAD",
    headers: { "user-agent": userAgent },
  });
  request.cf = VERIFIED_CF;
  globalThis.caches = { default: new FakeCache() };
  const response = await worker.fetch(request, { ...env, ...extraEnv }, ctx);
  await drain();
  return response;
}

test("an agent HEAD reports the same status and headers as GET, with no body", async () => {
  // spec: HEAD matches GET for agents.
  installFetch([policyRoute(), r2Miss]);
  const missing = await head("/pricing/index.md");
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), "");
  // spec: the missing-file HEAD carries the same headers as its GET.
  assert.deepEqual([...missing.headers], [...(await get("/pricing/index.md")).headers]);
  installFetch([policyRoute(), contentRoute()]);
  const hit = await head("/pricing/index.md");
  assert.equal(hit.status, 200);
  assert.equal(await hit.text(), "");
  assert.deepEqual([...hit.headers], [...(await get("/pricing/index.md")).headers]);
});

test("other HEAD requests still go to the origin and record nothing", async () => {
  // spec: all other HEAD behaviour is unchanged.
  const cases = [
    ["browser", policyRoute(), "/pricing/index.md", BROWSER, {}],
    ["agentic subtree", policyRoute({ agentic_path_prefix: "/ai" }), "/ai/pricing/index.md", GPTBOT, {}],
    ["capture binding", policyRoute(), "/pricing/index.md", GPTBOT, { CAPTURE_ONLY: "true" }],
    ["capture feed", policyRoute({ capture_only: true }), "/pricing/index.md", GPTBOT, {}],
  ];
  for (const [label, feedRoute, path, userAgent, extraEnv] of cases) {
    calls = [];
    installFetch([feedRoute, r2Miss]);
    const response = await head(path, userAgent, extraEnv);
    assert.equal(response.status, 200, label);
    assert.equal(response.headers.get("X-Norg-Edge"), null, label);
    assert.ok(!calls.some((c) => /\/edge\/(events|page-views)|r2\.norg\.test/.test(c.url)), label);
  }
});

// Coverage: Content-Type is case-insensitive and may carry parameters.
test("a mixed-case HTML content type with a charset still gives the 404", async () => {
  installFetch([policyRoute(), r2Miss, originRoute(200, "Text/HTML; charset=UTF-8")]);
  // spec: the origin "answers text/html", however it spells it.
  assert.equal((await get("/pricing/index.md")).status, 404);
});

// Coverage: `curl -I` with the override, and the skip list, apply to HEAD too.
test("HEAD honours ?agent=true and the per-page skip", async () => {
  installFetch([policyRoute(), r2Miss]);
  // spec: an agent HEAD reports the same status as GET.
  assert.equal((await head("/pricing/index.md?agent=true", BROWSER)).status, 404);
  installFetch([policyRoute({ skip_paths: ["/about"] }), r2Miss]);
  // spec: a skipped page's siblings stay the origin's.
  const skipped = await head("/about/index.md");
  assert.equal(skipped.status, 200);
  assert.equal(skipped.headers.get("X-Norg-Edge"), null);
});
