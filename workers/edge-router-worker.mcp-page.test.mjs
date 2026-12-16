/**
 * Edge router — the HTML page a browser gets from GET /mcp.
 *
 * Run with: node --test workers/edge-router-worker.mcp-page.test.mjs
 *
 * Drives the default fetch handler of both the source and the built bundle;
 * only the network, the Cache API and timer lengths are faked.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { buildMcpDiscoveryHtml } from "./lib/mcp-page.mjs";

const NORG_API = "https://api.norg.test";
const CONTENT_BASE = "https://r2.norg.test";
const SITE = "site-mcp-page";
const BROWSER_UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130 Safari/537.36";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";
const SCRIPT = "<script>alert(1)</script>";
const ESCAPED = "&lt;script&gt;alert(1)&lt;/script&gt;";
const NOTICE = "details are unavailable right now";
const GUIDE = "skill://public-directory-guide/SKILL.md";
const CATALOG_KEY = "https://norg-edge.internal/mcp-catalog/";
const TOOL_NAMES = ["search_directory", "get_business_info", "list_products", "list_articles", "get_content", "get_related"];
const NAVIGATION = ["get_directory_tree", "list_pages", "find_pages", "get_children"];
const MANIFEST = { name: "Shop", resources: [{ uri: "https://shop.example/", name: "Home" }] };
const ORIGIN_BODY = "<html>the customer's own /mcp</html>";

const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, error: console.error, caches: globalThis.caches };

let state; // what the faked NORG answers, and the calls it received
let cacheStore; // key -> Response
let timers; // delays the worker asked for
let moduleCounter = 0;

/** One tools/list entry with a required and an optional input. */
const tool = (name) => ({
  name,
  description: `Full description of ${name}.`,
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", description: "Words" }, limit: { type: "integer" } },
    required: ["query"],
  },
});

/** A promise that settles only when the caller aborts. */
const stalled = (init) =>
  new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  });

/** A 200 whose body never finishes until the caller aborts. */
const stalledBody = (init) =>
  new Response(
    new ReadableStream({
      start(controller) {
        init.signal.addEventListener("abort", () => controller.error(init.signal.reason));
      },
    }),
    { headers: { "content-type": "application/json" } },
  );

/** The public MCP's JSON-RPC result for one request. */
function mcpResult({ method, params }, site) {
  if (method === "tools/list") return { tools: state.toolsBySite[site] || state.tools };
  if (method === "resources/list") return { resources: state.resources };
  return { contents: [{ uri: params.uri, text: state.skillText }] };
}

/** Answer one POST to the public MCP, honouring the test's override. */
async function answerMcp(init) {
  // A client POST is forwarded as a stream; the worker's own calls send a string.
  const body = typeof init.body === "string" ? init.body : await new Response(init.body).text();
  const message = JSON.parse(body);
  const headers = new Headers(init.headers);
  state.posts.push({ method: message.method, headers, body });
  const custom = await state.mcp(message, init);
  if (custom) return custom;
  const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: mcpResult(message, headers.get("x-norg-site-id")) });
  return state.eventStream
    ? new Response(`event: message\r\ndata: ${reply}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } })
    : new Response(reply, { headers: { "content-type": "application/json" } });
}

async function fakeFetch(input, init = {}) {
  const url = typeof input === "string" ? input : input.url;
  if (url === `${NORG_API}/public-mcp/`) return answerMcp(init);
  if (url.startsWith(`${NORG_API}/api/v1/edge/bot-patterns`)) {
    return Response.json({ patterns: [], cidr_ranges: {} });
  }
  if (url.startsWith(`${CONTENT_BASE}/`)) {
    state.manifestPaths.push(new URL(url).pathname);
    return state.manifest(init);
  }
  if (url.startsWith(`${NORG_API}/`)) return Response.json({});
  throw new Error(`unexpected fetch ${url}`);
}

const manifestOk = () => Response.json(MANIFEST);

beforeEach(() => {
  cacheStore = new Map();
  timers = [];
  state = {
    manifest: manifestOk,
    manifestPaths: [],
    tools: TOOL_NAMES.map(tool),
    toolsBySite: {},
    resources: [{ uri: GUIDE, name: "SKILL.md", description: "How to use this directory" }],
    skillText: "---\nname: public-directory-guide\n---\n# Guide\n\nStart with search.\n",
    mcp: () => undefined,
    eventStream: false,
    posts: [],
  };
  globalThis.fetch = fakeFetch;
  globalThis.caches = {
    default: {
      match: async (req) => cacheStore.get(req.url ?? req)?.clone(),
      put: async (req, res) => void cacheStore.set(req.url ?? req, res.clone()),
      delete: async () => true,
    },
  };
  // Run deadlines 100 times faster, recording what was asked for.
  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    timers.push(ms);
    return real.setTimeout(fn, ms / 100, ...args);
  };
  console.error = () => {}; // the failure cases log by design
});

afterEach(() => {
  globalThis.fetch = real.fetch;
  globalThis.setTimeout = real.setTimeout;
  globalThis.caches = real.caches;
  console.error = real.error;
});

/** The cached catalogs; a cold isolate also caches its bot feed, which is not ours. */
const catalogKeys = () => [...cacheStore.keys()].filter((key) => key.includes("mcp-catalog"));

/** Tool names in the page's Tools section, in order. */
function pageToolNames(html) {
  const section = html.split("<h2>Tools</h2>")[1]?.split("<h2>Skills</h2>")[0] ?? "";
  return [...section.matchAll(/<h3><code>(.*?)<\/code><\/h3>/g)].map((m) => m[1]);
}

function assertSteps(text) {
  for (const client of ["Claude Desktop", "ChatGPT", "Gemini", "Claude Code"]) {
    assert.ok(text.includes(`<h3>${client}</h3>`), `${client} steps missing`);
  }
}

/** The full page: 200, steps, every tool and skill, no notice. */
function assertFullPage({ response, text }) {
  assert.equal(response.status, 200);
  assertSteps(text);
  assert.deepEqual(pageToolNames(text), TOOL_NAMES);
  assert.ok(text.includes("<code>public-directory-guide</code>"));
  assert.ok(!text.includes(NOTICE));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
}

/** The notice page: 200, steps, notice, no partial list, no-store. */
function assertNoticePage({ response, text }) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("vary"), "Accept");
  assert.equal(response.headers.get("x-norg-edge"), "mcp");
  assertSteps(text);
  assert.ok(text.includes(NOTICE), "notice missing");
  assert.ok(!text.includes("<h2>Tools</h2>") && !text.includes("<h2>Skills</h2>"));
}

const onMethod = (method, answer) => () => {
  state.mcp = (message, init) => (message.method === method ? answer(init, message) : undefined);
};
const manifestIs = (answer) => () => (state.manifest = answer);
const everyCall = (answer) => () => (state.mcp = (message) => answer(message));

const FAILURES = [
  ["manifest 500", manifestIs(() => new Response("{}", { status: 500 }))],
  ["manifest network error", manifestIs(() => { throw new Error("connection refused"); })],
  ["manifest stall", manifestIs(stalled)],
  ["catalog network error", everyCall(() => { throw new Error("connection refused"); })],
  ["catalog 429", everyCall(() => new Response("{}", { status: 429 }))],
  ["catalog JSON-RPC error", everyCall(({ id }) => Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "x" } }))],
  ["empty tool list", onMethod("tools/list", (init, { id }) => Response.json({ jsonrpc: "2.0", id, result: { tools: [] } }))],
  ["resources/list failure", onMethod("resources/list", () => new Response("", { status: 500 }))],
  ["tools/list stall", onMethod("tools/list", stalled)],
  ["resources/list stall", onMethod("resources/list", stalled)],
  ["resources/read stall", onMethod("resources/read", stalled)],
  ["reply body stall", onMethod("tools/list", stalledBody)],
  ["one unreadable skill of two", () => {
    state.resources = [...state.resources, { uri: "skill://broken/SKILL.md", name: "SKILL.md" }];
    state.mcp = ({ params }) => (params?.uri?.includes("broken") ? new Response("", { status: 500 }) : undefined);
  }],
];

const PARITY_TOOL = { ...tool("search"), description: 'Find "things" & more' };
const PARITY_SKILL = { name: "guide", description: "How to start", text: "---\nname: guide\n---\n# Guide\n" };
const PARITY_CORPUS = [
  { endpointUrl: "https://a.example/mcp", protocolVersion: "2025-03-26" },
  { endpointUrl: "https://a.example/blog/mcp/", protocolVersion: "2025-03-26", tools: [PARITY_TOOL, { name: "bare" }], skills: [PARITY_SKILL] },
  { endpointUrl: "https://a.example/mcp", protocolVersion: "2025-03-26", unavailable: true },
  {
    endpointUrl: `https://a.example/">${SCRIPT}/mcp`,
    protocolVersion: "2025-03-26",
    tools: [{ ...PARITY_TOOL, name: SCRIPT }],
    skills: [{ ...PARITY_SKILL, text: SCRIPT }],
  },
];

for (const [target, path] of [["source", "./edge-router-worker.js"], ["bundle", "../src/edge-router-worker.js"]]) {
  describe(target, () => {
    let edge;

    beforeEach(async () => {
      moduleCounter += 1;
      edge = await import(`${path}?mcp-page=${moduleCounter}`);
    });

    /** Run one request through the worker, background work included. */
    async function drive(pathname, { method = "GET", accept, body, headers = {}, env = {} } = {}) {
      const pending = [];
      const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
      const request = new Request(`https://shop.example${pathname}`, {
        method,
        body,
        headers: { "user-agent": BROWSER_UA, ...(accept && { accept }), ...headers },
      });
      const bindings = {
        SITE_ID: SITE,
        NORG_SITE_KEY: "test-key",
        NORG_API_URL: NORG_API,
        NORG_CONTENT_BASE: CONTENT_BASE,
        ORIGIN: { fetch: async () => new Response(ORIGIN_BODY, { headers: { "content-type": "text/html" } }) },
        ...env,
      };
      const response = await edge.default.fetch(request, bindings, ctx);
      const text = await response.text();
      await Promise.allSettled(pending);
      return { response, text };
    }

    const page = (pathname = "/mcp", options = {}) => drive(pathname, { accept: BROWSER_ACCEPT, ...options });

    test("a browser gets the steps, every tool with its inputs, and the skill", async () => {
      const result = await page();
      assertFullPage(result);
      const { text } = result;
      for (const name of NAVIGATION) assert.ok(!text.includes(name), `${name} listed`);
      assert.ok(text.includes("Full description of get_content."));
      assert.ok(text.includes("<code>query</code></td><td>string</td><td>required</td>"));
      assert.ok(text.includes("<code>limit</code></td><td>integer</td><td>optional</td>"));
      assert.ok(text.includes("How to use this directory"));
      assert.ok(text.includes("# Guide\n\nStart with search."));
      assert.ok(text.includes('<p class="endpoint">https://shop.example/mcp</p>'));
    });

    test("the page is private, no-store, Vary: Accept and tagged X-Norg-Edge: mcp", async () => {
      const { headers } = (await page()).response;
      assert.equal(headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(headers.get("cache-control"), "private, no-store");
      assert.equal(headers.get("vary"), "Accept");
      assert.equal(headers.get("x-norg-edge"), "mcp");
    });

    test("Accept is matched whatever its case", async () => {
      assertFullPage(await drive("/mcp", { accept: "Text/HTML" }));
    });

    test("/blog/mcp reads its own manifest and shows its own address", async () => {
      const result = await page("/blog/mcp");
      assertFullPage(result);
      assert.ok(result.text.includes('<p class="endpoint">https://shop.example/blog/mcp</p>'));
      assert.equal(state.manifestPaths.length, 1);
      assert.ok(state.manifestPaths[0].endsWith("/blog/mcp.json"), state.manifestPaths[0]);
    });

    test("HEAD has GET's status and headers and no body", async () => {
      const get = await page();
      const head = await page("/mcp", { method: "HEAD" });
      assert.equal(head.response.status, get.response.status);
      assert.deepEqual([...head.response.headers], [...get.response.headers]);
      assert.equal(head.text, "");
    });

    test("event-stream replies give the same page as JSON replies", async () => {
      const fromJson = await page();
      cacheStore.clear();
      state.eventStream = true;
      assert.equal((await page()).text, fromJson.text);
    });

    test("tools without any public skill give a full page, cached", async () => {
      state.resources = [];
      const { text } = await page();
      assert.deepEqual(pageToolNames(text), TOOL_NAMES);
      assert.ok(!text.includes(NOTICE) && !text.includes("<h2>Skills</h2>"));
      assert.equal(catalogKeys().length, 1);
    });

    test("catalog calls carry the site's credentials and nothing of the visitor's", async () => {
      await page("/mcp", { headers: { cookie: "session=1", authorization: "Bearer visitor" } });
      assert.deepEqual(state.posts.map((p) => p.method).sort(), ["resources/list", "resources/read", "tools/list"]);
      for (const { headers } of state.posts) {
        assert.equal(headers.get("x-norg-site-id"), SITE);
        assert.equal(headers.get("x-norg-site-key"), "test-key");
        assert.equal(headers.get("accept"), "application/json, text/event-stream");
        assert.equal(headers.get("cookie"), null);
        assert.equal(headers.get("authorization"), null);
      }
    });

    const jsonCases = [
      ...[undefined, "*/*", "application/json"].map((accept) => ["/mcp", accept]),
      ...["/mcp.json", "/sse"].flatMap((p) => [BROWSER_ACCEPT, "*/*", undefined].map((accept) => [p, accept])),
    ];
    for (const [pathname, accept] of jsonCases) {
      test(`GET ${pathname} with Accept ${accept ?? "(none)"} keeps the JSON manifest`, async () => {
        const { response, text } = await drive(pathname, { accept });
        assert.equal(response.status, 200);
        assert.deepEqual([...response.headers], [["content-type", "application/json"], ["x-norg-edge", "mcp"]]);
        assert.deepEqual(JSON.parse(text), MANIFEST);
        assert.deepEqual(state.posts, [], "no catalog call for a JSON caller");
      });
    }

    test("POST /mcp is forwarded unchanged, even when it accepts text/html", async () => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list", params: {} });
      const { response, text } = await drive("/mcp", {
        method: "POST",
        accept: BROWSER_ACCEPT,
        body,
        headers: { "content-type": "application/json" },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/json");
      assert.deepEqual(JSON.parse(text), { jsonrpc: "2.0", id: 7, result: { tools: state.tools } });
      assert.equal(state.posts.length, 1);
      assert.equal(state.posts[0].body, body);
      assert.equal(state.posts[0].headers.get("x-norg-edge-page"), "/mcp");
    });

    for (const [name, mcp] of [["", () => undefined], [", without waiting for a stalled catalog", (m, init) => stalled(init)]]) {
      test(`a manifest 404 leaves /mcp to the customer's site${name}`, async () => {
        state.manifest = () => new Response("", { status: 404 });
        state.mcp = mcp;
        const { response, text } = await page();
        assert.equal(text, ORIGIN_BODY);
        assert.equal(response.headers.get("x-norg-edge"), null);
        assert.deepEqual(catalogKeys(), []);
      });
    }

    for (const [name, breakIt] of FAILURES) {
      test(`${name}: notice page, nothing cached, then full recovery`, { timeout: 5000 }, async () => {
        const healthy = { ...state };
        breakIt();
        assertNoticePage(await page());
        assert.deepEqual(catalogKeys(), []);
        Object.assign(state, healthy);
        assertFullPage(await page());
      });
    }

    test("the catalog deadline is 3000 ms, shared by all the calls", async () => {
      await page(); // warm the bot feed, so only this page's timers are counted
      cacheStore.clear();
      timers = [];
      await page();
      assert.equal(timers.filter((ms) => ms === 3000).length, 1, JSON.stringify(timers));
    });

    test("a cached catalog does not hide a manifest failure", async () => {
      await page();
      state.manifest = () => new Response("{}", { status: 500 });
      assertNoticePage(await page());
    });

    test("a cached catalog still gives the full page while the public MCP is down", async () => {
      await page();
      state.mcp = () => { throw new Error("connection refused"); };
      assertFullPage(await page());
    });

    test("a catalog is cached for 300 s, and a new tool appears once it expires", async () => {
      await page();
      assert.deepEqual(catalogKeys(), [`${CATALOG_KEY}${SITE}`]);
      assert.equal(cacheStore.get(catalogKeys()[0]).headers.get("cache-control"), "max-age=300");
      state.tools = [...state.tools, tool("brand_new_tool")];
      state.posts = [];
      assertFullPage(await page());
      assert.deepEqual(state.posts, [], "a cached catalog needs no call");
      cacheStore.clear(); // the entry expires
      assert.ok(pageToolNames((await page()).text).includes("brand_new_tool"));
    });

    test("two sites on one zone never see each other's catalog", async () => {
      state.toolsBySite = { a: [tool("only_a")], b: [tool("only_b")] };
      for (let round = 0; round < 2; round += 1) {
        for (const id of ["a", "b"]) {
          assert.deepEqual(pageToolNames((await page("/mcp", { env: { SITE_ID: id } })).text), [`only_${id}`]);
        }
      }
      assert.deepEqual(catalogKeys().sort(), [`${CATALOG_KEY}a`, `${CATALOG_KEY}b`]);
    });

    test("an install without a SITE_ID never caches a catalog", async () => {
      assertFullPage(await page("/mcp", { env: { SITE_ID: "" } }));
      assert.deepEqual(catalogKeys(), []);
    });

    test("a failing cache still gives the full page", async () => {
      const broken = async () => { throw new Error("cache down"); };
      globalThis.caches.default.match = broken;
      globalThis.caches.default.put = broken;
      assertFullPage(await page());
    });

    for (const entry of ["not json", "null", "{}", '{"tools":[],"skills":[]}', '{"tools":[{"name":"old"}]}']) {
      test(`an unusable cache entry (${entry}) is replaced by live data`, async () => {
        cacheStore.set(`${CATALOG_KEY}${SITE}`, new Response(entry));
        assertFullPage(await page());
        assert.equal((await cacheStore.get(`${CATALOG_KEY}${SITE}`).clone().json()).tools.length, TOOL_NAMES.length);
      });
    }

    test("script tags in tool and skill text are escaped", async () => {
      state.tools = [{ ...tool(`t${SCRIPT}`), description: `tool ${SCRIPT}` }];
      state.resources[0].description = `skill ${SCRIPT}`;
      state.skillText = `text ${SCRIPT}`;
      const { text } = await page();
      for (const prefix of ["t", "tool ", "skill ", "text "]) {
        assert.ok(text.includes(prefix + ESCAPED), `not escaped: ${prefix}`);
      }
      assert.ok(!text.includes("<script"));
    });

    test("the exported page builder matches lib/mcp-page.mjs", () => {
      for (const input of PARITY_CORPUS) {
        assert.equal(edge.__test_buildMcpDiscoveryHtml(input), buildMcpDiscoveryHtml(input), input.endpointUrl);
      }
    });
  });
}
