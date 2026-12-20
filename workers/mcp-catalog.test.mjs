/**
 * lib/mcp-catalog.mjs — load one site's tools and public skills, all or nothing.
 *
 * Run with: node --test workers/mcp-catalog.test.mjs
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { loadMcpCatalog } from "./lib/mcp-catalog.mjs";

const ENDPOINT = "https://api.norg.test/public-mcp/";
const HEADERS = { "X-Norg-Site-Id": "site-1", Accept: "application/json, text/event-stream" };
const GUIDE = "skill://guide/SKILL.md";
const TOOLS = [{ name: "search", description: "Find things", inputSchema: { type: "object" } }];
const EXPECTED = {
  tools: TOOLS,
  skills: [{ name: "guide", description: "How to start", text: "# Guide\n" }],
};

const realFetch = globalThis.fetch;
let results; // method -> JSON-RPC result
let override; // (message, init) -> Response, or undefined for the normal answer
let calls; // [{url, init, message}]

const json = (message) =>
  new Response(JSON.stringify(message), { headers: { "content-type": "application/json" } });

const eventStream = (text) =>
  new Response(text, { headers: { "content-type": "text/event-stream; charset=utf-8" } });

const load = (timeoutMs = 1000) => loadMcpCatalog({ endpoint: ENDPOINT, headers: HEADERS, timeoutMs });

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
        controller.enqueue(new TextEncoder().encode("{"));
        init.signal.addEventListener("abort", () => controller.error(init.signal.reason));
      },
    }),
    { headers: { "content-type": "application/json" } },
  );

beforeEach(() => {
  calls = [];
  override = () => undefined;
  results = {
    "tools/list": { tools: TOOLS },
    "resources/list": {
      resources: [
        { uri: GUIDE, name: "SKILL.md", description: "How to start" },
        { uri: "skill://guide/notes.md", name: "notes.md" },
        { uri: "https://shop.example/", name: "Home" },
      ],
    },
    "resources/read": { contents: [{ uri: GUIDE, text: "# Guide\n" }] },
  };
  globalThis.fetch = async (url, init) => {
    const message = JSON.parse(init.body);
    calls.push({ url, init, message });
    const custom = await override(message, init);
    return custom || json({ jsonrpc: "2.0", id: message.id, result: results[message.method] });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("tools are returned as served, and a skill is named from its URI", async () => {
  assert.deepEqual(await load(), EXPECTED);
});

test("every call is a POST to the endpoint with the given headers, and only SKILL.md is read", async () => {
  await load();
  assert.deepEqual(calls.map((c) => c.message.method).sort(), ["resources/list", "resources/read", "tools/list"]);
  for (const { url, init, message } of calls) {
    assert.equal(url, ENDPOINT);
    assert.equal(init.method, "POST");
    assert.deepEqual(init.headers, HEADERS);
    assert.equal(message.jsonrpc, "2.0");
  }
  assert.equal(new Set(calls.map((c) => c.message.id)).size, 3, "ids must be unique");
  assert.equal(calls.find((c) => c.message.method === "resources/read").message.params.uri, GUIDE);
});

for (const [name, eol] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"]]) {
  test(`an event-stream reply (${name}) gives the same catalog as a JSON reply`, async () => {
    override = ({ id, method }) => {
      const lines = JSON.stringify({ jsonrpc: "2.0", id, result: results[method] }, null, 1).split("\n");
      return eventStream(
        [
          ": keep-alive",
          "",
          "id: 0",
          "data:",
          "",
          "event: message",
          'data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}',
          "",
          "event: message",
          ...lines.map((line) => `data: ${line}`),
          "",
          "",
        ].join(eol),
      );
    };
    assert.deepEqual(await load(), EXPECTED);
  });
}

test("a site with no public skill is a success with an empty skill list", async () => {
  results["resources/list"] = { resources: [{ uri: "https://shop.example/", name: "Home" }] };
  assert.deepEqual(await load(), { tools: TOOLS, skills: [] });
});

const FAILURES = [
  ["a network error", () => (override = () => { throw new Error("connection refused"); })],
  ["a non-2xx reply", () => (override = () => new Response("{}", { status: 429 }))],
  ["a JSON-RPC error", () => (override = ({ id }) => json({ jsonrpc: "2.0", id, error: { code: -32601, message: "no" } }))],
  ["a body that is not JSON", () => (override = () => new Response("<html>", { headers: { "content-type": "text/html" } }))],
  ["a stream with no answer to the request", () => (override = ({ method }) => eventStream(`data: ${JSON.stringify({ jsonrpc: "2.0", id: 999, result: results[method] })}\n\n`))],
  ["an empty tool list", () => (results["tools/list"] = { tools: [] })],
  ["a missing tool list", () => (results["tools/list"] = {})],
  ["a missing resource list", () => (results["resources/list"] = {})],
  ["a skill with no text", () => (results["resources/read"] = { contents: [{ uri: GUIDE, blob: "AA==" }] })],
];

for (const [name, breakIt] of FAILURES) {
  test(`${name} rejects`, async () => {
    breakIt();
    await assert.rejects(load());
  });
}

for (const method of ["tools/list", "resources/list", "resources/read"]) {
  for (const [where, stall] of [["", stalled], [" body", stalledBody]]) {
    test(`a stalled ${method}${where} rejects at the deadline`, { timeout: 2000 }, async () => {
      override = (message, init) => (message.method === method ? stall(init) : undefined);
      await assert.rejects(load(20), { name: "AbortError" });
    });
  }
}

test("a failed call stops the calls still running", { timeout: 2000 }, async () => {
  override = (message, init) =>
    message.method === "tools/list" ? new Response("", { status: 500 }) : stalled(init);
  await assert.rejects(load(60_000), /tools\/list answered 500/);
  assert.ok(calls.every((c) => c.init.signal.aborted));
});
