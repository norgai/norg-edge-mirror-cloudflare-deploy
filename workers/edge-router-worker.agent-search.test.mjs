/**
 * Edge-router worker: GET and QUERY /.well-known/search, origin first.
 *
 * Run with: node --test edge-router-worker.agent-search.test.mjs
 */

import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";

import { EDGE_SCRIPT_VERSION } from "./edge-router-worker.js";

const env = {
  SITE_ID: "site-123",
  NORG_API_URL: "https://api.norg.test",
  NORG_CONTENT_BASE: "https://r2.norg.test",
  NORG_SITE_KEY: "nek_live_secret",
};
const SEARCH = "https://customer.com/.well-known/search";
const UA = "Mozilla/5.0 (compatible; GPTBot/1.0)";

let calls;
let handleRequest;
let feedExtra;
let originReply;
let searchReply;
let moduleCounter = 0;

const ctx = { waitUntil: () => {} };

const reply = (status, body, type) =>
  new Response(body, { status, headers: { "content-type": type } });

const feed = () =>
  reply(
    200,
    JSON.stringify({
      patterns: [{ pattern: "gptbot", company: "openai", purpose: "training" }],
      cidr_ranges: {},
      ...feedExtra,
    }),
    "application/json",
  );

beforeEach(async () => {
  calls = [];
  feedExtra = {};
  originReply = () => reply(404, "origin 404", "text/plain");
  searchReply = () => reply(200, "# results\n", "text/markdown");
  globalThis.caches = {
    default: { match: async () => undefined, put: async () => {}, delete: async () => {} },
  };
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init);
    const body = request.body ? await request.text() : null;
    calls.push({ url: request.url, method: request.method, headers: request.headers, body });
    if (request.url.includes("/edge/bot-patterns")) return feed();
    if (request.url.includes("/public/agent-search")) return searchReply();
    return originReply();
  };
  moduleCounter += 1;
  const mod = await import(`./edge-router-worker.js?search=${moduleCounter}`);
  handleRequest = mod.__test_handleRequest;
});

const get = (query = "") =>
  handleRequest(new Request(`${SEARCH}${query}`, { headers: { "user-agent": UA } }), env, ctx);

const query = (url = SEARCH) =>
  handleRequest(
    new Request(url, {
      method: "QUERY",
      headers: { "content-type": "application/json", cookie: "s=1" },
      body: '{"q":"shoes"}',
    }),
    env,
    ctx,
  );

const searchCalls = () => calls.filter((c) => c.url.includes("/public/agent-search"));
const loggedVisits = () => calls.filter((c) => c.url.includes("/edge/events"));

test("the release is the first search-capable version", () => {
  assert.equal(EDGE_SCRIPT_VERSION, "1.0.0");
});

test("an origin 200 non-HTML reply is returned untouched", async () => {
  originReply = () => reply(200, "# own search\n", "text/markdown");
  const res = await get("?q=shoes");
  assert.equal(await res.text(), "# own search\n");
  assert.equal(res.headers.get("x-norg-edge"), null);
  assert.equal(searchCalls().length, 0);
});

for (const [name, miss] of [
  ["404", () => reply(404, "nf", "text/plain")],
  ["error status", () => reply(500, "boom", "text/plain")],
  ["HTML catch-all", () => reply(200, "<html></html>", "text/html; charset=utf-8")],
  ["network failure", () => Promise.reject(new TypeError("down"))],
]) {
  test(`an origin ${name} is answered by NORG with host and query`, async () => {
    originReply = miss;
    const res = await get("?q=shoes&host=other.com&max_results=3");
    assert.equal(await res.text(), "# results\n");
    assert.equal(res.headers.get("x-norg-edge"), "search");
    assert.equal(res.headers.get("cache-control"), "no-store");
    const [call] = searchCalls();
    assert.equal(
      call.url,
      "https://api.norg.test/api/v1/public/agent-search?q=shoes&max_results=3&host=customer.com",
    );
    assert.equal(call.headers.get("x-norg-site-id"), "site-123");
    assert.equal(call.headers.get("x-norg-site-key"), "nek_live_secret");
    assert.equal(call.headers.get("user-agent"), UA);
    const visit = JSON.parse(Buffer.from(call.headers.get("x-norg-visit"), "base64url"));
    assert.equal(visit.bot_name, "gptbot");
    assert.equal(loggedVisits().length, 0);
  });
}

test("a QUERY body reaches both the origin probe and NORG, without cookies", async () => {
  const res = await query();
  assert.equal(res.headers.get("x-norg-edge"), "search");
  const [call] = searchCalls();
  assert.equal(call.method, "QUERY");
  assert.equal(call.body, '{"q":"shoes"}');
  assert.equal(call.headers.get("content-type"), "application/json");
  assert.equal(call.headers.get("cookie"), null);
  const probe = calls.find((c) => c.url === SEARCH);
  assert.equal(probe.body, '{"q":"shoes"}');
});

test("QUERY to any other path goes to the origin only", async () => {
  const res = await query("https://customer.com/products");
  assert.equal(await res.text(), "origin 404");
  assert.deepEqual(
    calls.map((c) => [c.url, c.body]),
    [["https://customer.com/products", '{"q":"shoes"}']],
  );
});

test("agent_search.enabled=false passes through with no search call", async () => {
  feedExtra = { agent_search: { enabled: false } };
  for (const res of [await get(), await query()]) {
    assert.equal(await res.text(), "origin 404");
  }
  assert.equal(searchCalls().length, 0);
});

test("the API's own status and Retry-After are kept", async () => {
  searchReply = () =>
    new Response("slow down", { status: 429, headers: { "retry-after": "7" } });
  const res = await get();
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "7");
});

test("an unreachable API answers 503, tagged", async () => {
  searchReply = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
  const res = await get();
  assert.equal(res.status, 503);
  assert.equal(await res.text(), "Search is unavailable");
  assert.equal(res.headers.get("x-norg-edge"), "search");
});
