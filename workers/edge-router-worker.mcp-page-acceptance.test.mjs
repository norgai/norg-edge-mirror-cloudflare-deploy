/**
 * Edge router — acceptance cases for the GET /mcp page that need more than one
 * tool, skill, site or moment in time.
 *
 * Run with: node --test workers/edge-router-worker.mcp-page-acceptance.test.mjs
 *
 * Complements edge-router-worker.mcp-page.test.mjs. Drives the source worker's
 * fetch handler; only the network, the Cache API and the clock are faked.
 * bundle-freshness.test.mjs ties the shipped bundle to this source.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

const NORG_API = "https://api.norg.test";
const CONTENT_BASE = "https://r2.norg.test";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";
const NOTICE = "details are unavailable right now";
const ORIGIN_BODY = "<html>the customer's own page</html>";
const MANIFEST = { name: "Shop" };

const real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, error: console.error, caches: globalThis.caches };

let worker;
let nowSeconds; // the fake cache's clock
let cacheStore; // key -> {response, expires}
let sites; // SITE_ID -> {tools, skills: [{uri, description, text}]}
let feed; // answers the bot-pattern feed
let manifest; // answers the manifest fetch
let mcp; // (message, init) -> Response or undefined; overrides the public MCP
let norgContentCalls; // manifest and catalog calls
let moduleCounter = 0;

const simpleTool = (name) => ({ name, description: `About ${name}.`, inputSchema: { type: "object" } });

/** The public MCP: each site gets only its own tools and skills. */
async function answerMcp(init) {
  const body = typeof init.body === "string" ? init.body : await new Response(init.body).text();
  const message = JSON.parse(body);
  const custom = await mcp(message, init);
  if (custom) return custom;
  const site = sites[new Headers(init.headers).get("x-norg-site-id")];
  const results = {
    "tools/list": () => ({ tools: site.tools }),
    "resources/list": () => ({ resources: site.skills.map(({ uri, description }) => ({ uri, name: "SKILL.md", description })) }),
    "resources/read": () => ({ contents: [{ uri: message.params.uri, text: site.skills.find((s) => s.uri === message.params.uri).text }] }),
  };
  return Response.json({ jsonrpc: "2.0", id: message.id, result: results[message.method]() });
}

beforeEach(async () => {
  nowSeconds = 0;
  cacheStore = new Map();
  norgContentCalls = [];
  sites = { shop: { tools: [simpleTool("search")], skills: [] } };
  feed = () => Response.json({ patterns: [], cidr_ranges: {} });
  manifest = () => Response.json(MANIFEST);
  mcp = () => undefined;
  console.error = () => {}; // the failure cases log by design
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith(`${NORG_API}/api/v1/edge/bot-patterns`)) return feed();
    if (url === `${NORG_API}/public-mcp/`) {
      norgContentCalls.push(url);
      return answerMcp(init);
    }
    if (url.startsWith(`${CONTENT_BASE}/`)) {
      norgContentCalls.push(url);
      return manifest();
    }
    return Response.json({});
  };
  // Honours the stored TTL, so expiry is the worker's choice and not the test's.
  globalThis.caches = {
    default: {
      match: async (req) => {
        const entry = cacheStore.get(req.url ?? req);
        return entry && nowSeconds < entry.expires ? entry.response.clone() : undefined;
      },
      put: async (req, response) => {
        const ttl = Number(/max-?age=(\d+)/.exec(response.headers.get("cache-control"))[1]);
        cacheStore.set(req.url ?? req, { response: response.clone(), expires: nowSeconds + ttl });
      },
      delete: async () => true,
    },
  };
  moduleCounter += 1;
  worker = (await import(`./edge-router-worker.js?mcp-acceptance=${moduleCounter}`)).default;
});

afterEach(() => {
  globalThis.fetch = real.fetch;
  globalThis.setTimeout = real.setTimeout;
  globalThis.caches = real.caches;
  console.error = real.error;
});

/** Run one request through the worker, background work included. */
async function drive(path, { method = "GET", accept = BROWSER_ACCEPT, body, env = {} } = {}) {
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
  const bindings = {
    SITE_ID: "shop",
    NORG_SITE_KEY: "test-key",
    NORG_API_URL: NORG_API,
    NORG_CONTENT_BASE: CONTENT_BASE,
    ORIGIN: { fetch: async () => new Response(ORIGIN_BODY, { headers: { "content-type": "text/html" } }) },
    ...env,
  };
  const request = new Request(`https://shop.example${path}`, {
    method,
    body,
    headers: { accept, "user-agent": "Mozilla/5.0 (Macintosh) Chrome/130 Safari/537.36" },
  });
  const response = await worker.fetch(request, bindings, ctx);
  const text = await response.text();
  await Promise.allSettled(pending);
  return { response, text };
}

/** The page's entries as name -> HTML of that entry alone, for one section. */
function entries(html, section) {
  const body = html.split(`<h2>${section}</h2>`)[1]?.split(/<h2>|<p class="manifest">/)[0] ?? "";
  return Object.fromEntries(
    body.split("<h3><code>").slice(1).map((part) => {
      const [name, rest] = part.split("</code></h3>");
      return [name, rest];
    }),
  );
}

/** One input table's rows as [name, type, required, description]. */
const inputRows = (entry) =>
  [...entry.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) =>
    m.slice(1).map((cell) => cell.replace(/<[^>]+>/g, "")),
  );

test("each tool is shown with its own description and its own inputs", async () => {
  sites.shop.tools = [
    {
      name: "search",
      description: "Find products.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", description: "Words" }, limit: { type: "integer", description: "Max" } },
        required: ["query"],
      },
    },
    {
      name: "get_item",
      description: "Read one product.",
      inputSchema: { type: "object", properties: { id: { type: "integer", description: "Key" } }, required: ["id"] },
    },
  ];
  const tools = entries((await drive("/mcp")).text, "Tools");
  // AC1: "every tool the public MCP returned (name, description, and each input with its type and whether it is required)"
  assert.deepEqual(Object.keys(tools), ["search", "get_item"]);
  assert.ok(tools.search.includes("Find products.") && !tools.search.includes("Read one product."));
  assert.ok(tools.get_item.includes("Read one product."));
  assert.deepEqual(inputRows(tools.search), [
    ["query", "string", "required", "Words"],
    ["limit", "integer", "optional", "Max"],
  ]);
  assert.deepEqual(inputRows(tools.get_item), [["id", "integer", "required", "Key"]]);
});

test("an input's type is readable for unions and arrays, not only plain types", async () => {
  const properties = {
    any_of: { anyOf: [{ type: "string" }, { type: "null" }] },
    one_of: { oneOf: [{ type: "integer" }, { type: "boolean" }] },
    type_list: { type: ["string", "null"] },
    list: { type: "array", items: { type: "integer" } },
  };
  sites.shop.tools = [{ name: "search", description: "d", inputSchema: { type: "object", properties } }];
  const rows = inputRows(entries((await drive("/mcp")).text, "Tools").search);
  // AC1: "each input with its type"; the wording is inputType's documented form, "string or null"
  assert.deepEqual(rows.map(([name, type]) => [name, type]), [
    ["any_of", "string or null"],
    ["one_of", "integer or boolean"],
    ["type_list", "string or null"],
    ["list", "array of integer"],
  ]);
});

test("markup in an input's name, type or description, or in a skill's name, is escaped", async () => {
  const markup = "<img src=x onerror=alert(1)>";
  const escaped = "&lt;img src=x onerror=alert(1)&gt;";
  const properties = { [`name ${markup}`]: { type: `type ${markup}`, description: `about ${markup}` } };
  sites.shop.tools = [{ name: "search", description: "d", inputSchema: { type: "object", properties } }];
  sites.shop.skills = [{ uri: `skill://guide ${markup}/SKILL.md`, description: "d", text: "t" }];
  const { text } = await drive("/mcp");
  // AC21: "the text appears escaped"
  for (const field of ["name", "type", "about", "guide"]) {
    assert.ok(text.includes(`${field} ${escaped}`), `not escaped: ${field}`);
  }
  assert.ok(!text.includes("<img"));
});

test("a skill's leading frontmatter is left out, and the rest of its text is kept", async () => {
  sites.shop.skills = [
    { uri: "skill://guide/SKILL.md", description: "d", text: "---\nname: guide\n---\n# Guide\n\n---\nLast part.\n" },
  ];
  const { guide } = entries((await drive("/mcp")).text, "Skills");
  // skillBody's contract: "Skill text without its leading YAML frontmatter"
  assert.equal(/<pre class="skill">([\s\S]*?)<\/pre>/.exec(guide)[1], "# Guide\n\n---\nLast part.\n");
});

test("each public skill is shown under its URI name with its own description and text", async () => {
  sites.shop.skills = [
    { uri: "skill://public-directory-guide/SKILL.md", description: "How to browse", text: "# Browse\nStart here." },
    { uri: "skill://returns/SKILL.md", description: "How to return", text: "# Returns\nSend it back." },
  ];
  const skills = entries((await drive("/mcp")).text, "Skills");
  // AC7: "the skill appears as `public-directory-guide` with its description and text"
  assert.deepEqual(Object.keys(skills), ["public-directory-guide", "returns"]);
  assert.ok(skills["public-directory-guide"].includes("How to browse"));
  assert.ok(skills["public-directory-guide"].includes("# Browse\nStart here."));
  assert.ok(skills.returns.includes("How to return"));
  assert.ok(skills.returns.includes("# Returns\nSend it back."));
});

test("a new tool is hidden at 299 s and shown at 300 s", async () => {
  await drive("/mcp");
  sites.shop.tools = [simpleTool("search"), simpleTool("brand_new_tool")];
  norgContentCalls = [];
  nowSeconds = 299;
  // AC18: "cached less than 300 s ago ... no catalog call is made and a tool added since then is not shown"
  assert.deepEqual(Object.keys(entries((await drive("/mcp")).text, "Tools")), ["search"]);
  assert.ok(!norgContentCalls.some((url) => url.endsWith("/public-mcp/")));
  nowSeconds = 300;
  // AC19: "When the 300 s cache entry has expired ... the new tool is shown"
  assert.deepEqual(Object.keys(entries((await drive("/mcp")).text, "Tools")), ["search", "brand_new_tool"]);
});

test("two sites sharing one cache each show only their own tools and skills", async () => {
  sites = Object.fromEntries(
    ["alpha", "beta"].map((id) => [
      id,
      { tools: [simpleTool(`${id}_tool`)], skills: [{ uri: `skill://${id}-guide/SKILL.md`, description: id, text: `${id} text` }] },
    ]),
  );
  // Coverage: the second round is served from the cache, where a shared key would leak.
  for (const id of ["alpha", "beta", "alpha", "beta"]) {
    const { text } = await drive("/mcp", { env: { SITE_ID: id } });
    // AC20: "neither shows the other's tools or skills"
    assert.deepEqual(Object.keys(entries(text, "Tools")), [`${id}_tool`]);
    assert.deepEqual(Object.keys(entries(text, "Skills")), [`${id}-guide`]);
  }
});

test("slow catalog calls share one deadline instead of getting one each", { timeout: 10_000 }, async () => {
  sites.shop.skills = [{ uri: "skill://guide/SKILL.md", description: "d", text: "t" }];
  globalThis.setTimeout = (fn, ms = 0, ...args) => real.setTimeout(fn, ms / 10, ...args);
  // Two calls in sequence of 2000 ms each: both fit a 3000 ms budget alone, not together.
  mcp = (message, init) =>
    message.method === "tools/list"
      ? undefined
      : new Promise((resolve, reject) => {
          real.setTimeout(() => resolve(undefined), 200);
          init.signal.addEventListener("abort", () => reject(init.signal.reason));
        });
  const { response, text } = await drive("/mcp");
  // AC15: "When the shared MCP_FORWARD_TIMEOUT_MS deadline passes, Then ... the notice page is returned, uncached"
  assert.equal(response.status, 200);
  assert.ok(text.includes(NOTICE));
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(![...cacheStore.keys()].some((key) => key.includes("mcp-catalog")));
});

test("HEAD on the notice page has GET's status and headers and no body", async () => {
  manifest = () => new Response("{}", { status: 500 });
  const get = await drive("/mcp");
  const head = await drive("/mcp", { method: "HEAD" });
  assert.ok(get.text.includes(NOTICE));
  // AC4: "the status and headers match GET and the body is empty"
  assert.equal(head.response.status, get.response.status);
  assert.deepEqual([...head.response.headers], [...get.response.headers]);
  assert.equal(head.text, "");
});

for (const accept of ["application/xhtml+xml", "text/plain", "text/*"]) {
  test(`Accept ${accept} does not name text/html, so /mcp stays JSON`, async () => {
    const { response, text } = await drive("/mcp", { accept });
    // Ticket: "Any other Accept ... behave exactly as today"
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(text), MANIFEST);
  });
}

test("a query string still gets the page, and is left out of the address shown", async () => {
  const { text } = await drive("/mcp?utm_source=x");
  // Spec decision: "build the endpoint address from the request's origin and path"
  assert.ok(text.includes('<p class="endpoint">https://shop.example/mcp</p>'));
  assert.ok(!text.includes("utm_source"));
});

test("shell characters in the path are percent-encoded in the address and the command", async () => {
  manifest = () => new Response("{}", { status: 500 }); // the notice page answers for any path
  const { text } = await drive("/a&b/$(id);x|y'!*/mcp");
  const name = "%24%28id%29%3Bx%7Cy%27%21%2A"; // RFC 3986 percent-encoding, by hand
  const address = `https://shop.example/a%26b/${name}/mcp`;
  assert.ok(text.includes(NOTICE));
  assert.ok(text.includes(`<p class="endpoint">${address}</p>`));
  assert.ok(text.includes(`claude mcp add ${name} \\\n  --transport http ${address}</code>`));
  assert.ok(!text.includes("$(id)") && !text.includes(";x"));
});

test("every other reserved character in the path is encoded, and unreserved ones are kept", async () => {
  manifest = () => new Response("{}", { status: 500 });
  const { text } = await drive("/[a],b=c@d:e+f/Az09-._~/mcp");
  // RFC 3986 percent-encoding, by hand; the second segment is its whole unreserved set.
  const address = "https://shop.example/%5Ba%5D%2Cb%3Dc%40d%3Ae%2Bf/Az09-._~/mcp";
  assert.ok(text.includes(`<p class="endpoint">${address}</p>`));
  assert.ok(text.includes(`--transport http ${address}</code>`));
});

test("encoding the address shown changes neither the manifest looked up nor an encoded path", async () => {
  const { text } = await drive("/caf%C3%A9-(menu)/mcp");
  // Coverage: the manifest is stored under the path as requested.
  assert.ok(norgContentCalls.some((url) => url.endsWith("/caf%C3%A9-(menu)/mcp.json")));
  // Contract: "percent-encode every pathname character outside A-Z a-z 0-9 - . _ ~ / %"
  assert.ok(text.includes('<p class="endpoint">https://shop.example/caf%C3%A9-%28menu%29/mcp</p>'));
  assert.ok(!text.includes(NOTICE));
});

test("POST /mcp still falls back to the customer's site when NORG fails", async () => {
  mcp = () => new Response("{}", { status: 503 });
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const { response, text } = await drive("/mcp", { method: "POST", body });
  // AC11: "the forwarded request and the response are the same as today"
  assert.equal(text, ORIGIN_BODY);
  assert.equal(response.headers.get("x-norg-edge"), null);
});

// Coverage: the page must not appear on an install that is switched off.
const INACTIVE = [
  ["a disabled install", { EDGE_DISABLED: "true" }, null],
  ["a capture-only install", { CAPTURE_ONLY: "true" }, null],
  ["an install NORG refuses", {}, () => new Response("{}", { status: 403 })],
];
for (const [name, env, refusedFeed] of INACTIVE) {
  test(`${name} leaves a browser's /mcp to the customer's site`, async () => {
    if (refusedFeed) feed = refusedFeed;
    const { response, text } = await drive("/mcp", { env });
    assert.equal(text, ORIGIN_BODY);
    assert.equal(response.headers.get("x-norg-edge"), null);
    assert.deepEqual(norgContentCalls, []);
  });
}
