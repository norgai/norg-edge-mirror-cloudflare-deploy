/**
 * The live tool and skill catalog of one site, read from NORG's public MCP.
 *
 * Import-free, so the bundler can inline it. All or nothing: any failed call
 * rejects, so a caller never shows or caches a partial catalog.
 */

// A skill is named by its URI: the resource's own name is just "SKILL.md".
const SKILL_URI = /^skill:\/\/([^/]+)\/SKILL\.md$/;

/**
 * Parse the messages out of an event stream body.
 *
 * @param {string} text Complete text/event-stream body.
 * @returns {Array<Object>} JSON-RPC messages, in order.
 */
function eventStreamMessages(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n\n")
    .map((event) =>
      event
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    )
    .filter((data) => data.trim())
    .map((data) => JSON.parse(data));
}

/**
 * Find the answer to one request in a streamable-HTTP reply.
 *
 * The server may answer as plain JSON or as an event stream, and a stream can
 * carry notifications before the answer, so the reply is matched by id.
 *
 * @param {string} contentType Reply content type.
 * @param {string} text Reply body.
 * @param {number} id JSON-RPC request id.
 * @returns {?Object} The matching JSON-RPC response, or null.
 */
function findReply(contentType, text, id) {
  const messages = contentType.toLowerCase().includes("text/event-stream")
    ? eventStreamMessages(text)
    : [JSON.parse(text)];
  return messages.find((m) => m?.id === id && (m.result || m.error)) || null;
}

/**
 * Load the tools and public skills a site's public MCP serves.
 *
 * Costs two calls plus one per skill, and never retries: the site's rate
 * allowance is shared with real MCP clients. One deadline covers every call,
 * reply bodies included.
 *
 * @param {Object} options
 * @param {string} options.endpoint Public MCP URL, with its trailing slash.
 * @param {Object} options.headers Request headers, including the site's credentials.
 * @param {number} options.timeoutMs Deadline shared by all the calls.
 * @returns {Promise<{tools: Array, skills: Array}>} tools/list entries, and
 *   skills as {name, description, text}. Rejects on any failure, and when the
 *   tool list is empty. No public skill is a success.
 */
export async function loadMcpCatalog({ endpoint, headers, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let lastId = 0;

  const call = async (method, params = {}) => {
    const id = ++lastId;
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${method} answered ${response.status}`);
    const text = await response.text();
    const reply = findReply(response.headers.get("content-type") || "", text, id);
    if (!reply?.result) throw new Error(`${method} returned no result`);
    return reply.result;
  };

  const readSkill = async ({ uri, description }) => {
    const { contents } = await call("resources/read", { uri });
    const text = contents?.find((part) => typeof part?.text === "string")?.text;
    if (text === undefined) throw new Error("resources/read returned no text");
    return { name: SKILL_URI.exec(uri)[1], description: description || "", text };
  };

  try {
    const [{ tools }, { resources }] = await Promise.all([
      call("tools/list"),
      call("resources/list"),
    ]);
    if (!Array.isArray(tools) || !tools.length) throw new Error("tools/list is empty");
    if (!Array.isArray(resources)) throw new Error("resources/list has no list");
    const skills = await Promise.all(
      resources.filter((resource) => SKILL_URI.test(resource?.uri)).map(readSkill),
    );
    return { tools, skills };
  } finally {
    clearTimeout(timer);
    controller.abort(); // after a failure, stop the calls still running
  }
}
