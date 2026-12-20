/**
 * Agent search for a self-hosted site: GET and QUERY /.well-known/search,
 * forwarded to NORG's public search when the customer's origin has no answer.
 *
 * Follows the upstream request and reply contract of content-craft's
 * infrastructure/cloudflare/workers/lib/agent-search.mjs. It cannot be copied
 * verbatim: that one authenticates with a NORG-internal token, which must never
 * ship into a customer account. The caller passes the per-site headers instead.
 * The API records the one visit, so nothing is logged here.
 */

export const AGENT_SEARCH_PATH = "/.well-known/search";

const SEARCH_METHODS = new Set(["GET", "QUERY"]);
const UPSTREAM_TIMEOUT_MS = 10000;

/**
 * @param {string} method HTTP method.
 * @param {string} pathname Request pathname.
 * @returns {boolean} True for a request this module answers.
 */
export function isAgentSearch(method, pathname) {
  return pathname === AGENT_SEARCH_PATH && SEARCH_METHODS.has(method);
}

/**
 * Visitor details in the X-Norg-Visit wire format (base64url JSON). Field names
 * are the API's; the client IP is left out, as it is from edge events.
 *
 * @param {Request} request Incoming request.
 * @param {Object} classification Bot classification.
 * @returns {string} Encoded header value.
 */
function visitHeaderValue(request, classification) {
  const cf = request.cf || {};
  const visit = {
    is_ai_bot: classification.is_ai_bot,
    bot_name: classification.bot_name,
    company: classification.company,
    purpose: classification.purpose,
    ip_country: cf.country || null,
    ip_city: cf.city || null,
    asn: cf.asn || null,
    as_organization: cf.asOrganization || null,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(visit));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * The API URL for one search. The site is always the host the request arrived
 * on: a caller's own `host` parameter is dropped.
 *
 * @param {string} apiUrl NORG API base URL.
 * @param {URL} url Incoming request URL.
 * @returns {string} Upstream URL.
 */
function upstreamUrl(apiUrl, url) {
  const upstream = new URL(`${apiUrl}/api/v1/public/agent-search`);
  for (const [name, value] of url.searchParams) {
    if (name.toLowerCase() !== "host") upstream.searchParams.append(name, value);
  }
  upstream.searchParams.set("host", url.hostname);
  return upstream.toString();
}

/**
 * Upstream fetch options. Only User-Agent and, for QUERY, Content-Type and the
 * body are taken from the caller: never cookies or credentials.
 *
 * @param {Request} request Incoming request.
 * @param {Object} headers Per-site headers from the router.
 * @returns {Object} Options for fetch().
 */
function upstreamInit(request, headers) {
  const sent = { ...headers };
  const userAgent = request.headers.get("user-agent");
  if (userAgent) sent["User-Agent"] = userAgent;
  const init = {
    method: request.method,
    headers: sent,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  };
  if (request.method === "QUERY") {
    const contentType = request.headers.get("content-type");
    if (contentType) sent["Content-Type"] = contentType;
    // Streamed, not buffered: the API enforces its own body cap (413).
    init.body = request.body;
    init.duplex = "half";
  }
  return init;
}

/**
 * The headers every search reply carries.
 *
 * @param {?Headers} upstream API reply headers, or null when unreachable.
 * @returns {Headers} Reply headers: tagged and never cached.
 */
function replyHeaders(upstream) {
  const headers = new Headers({
    "X-Norg-Edge": "search",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["Content-Type", "Retry-After"]) {
    const value = upstream?.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/**
 * Forward one search to NORG.
 *
 * @param {Request} request Incoming GET or QUERY request.
 * @param {URL} url Incoming request URL.
 * @param {Object} options Upstream options.
 * @param {string} options.apiUrl NORG API base URL.
 * @param {Object} options.headers Per-site headers (auth, edge version).
 * @param {Object} options.classification Bot classification of the caller.
 * @returns {Promise<Response>} The API's answer with its own status, or a 503
 *   when the API cannot be reached in time.
 */
export async function proxyAgentSearch(request, url, { apiUrl, headers, classification }) {
  try {
    const upstream = await fetch(
      upstreamUrl(apiUrl, url),
      upstreamInit(request, {
        ...headers,
        "X-Norg-Visit": visitHeaderValue(request, classification),
      }),
    );
    return new Response(upstream.body, {
      status: upstream.status,
      headers: replyHeaders(upstream.headers),
    });
  } catch (e) {
    console.error("norg edge agent search failed", e);
    const unavailable = replyHeaders(null);
    unavailable.set("Content-Type", "text/plain; charset=utf-8");
    return new Response("Search is unavailable", { status: 503, headers: unavailable });
  }
}
