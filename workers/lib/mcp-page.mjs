/**
 * The HTML page a browser gets from GET /mcp: connection steps, then the
 * tools and public skills the host serves.
 *
 * Import-free on purpose: NORG's own worker carries the same renderer, so both
 * render the same page. Callers pass live data; nothing here names a
 * tool or a skill. Every interpolated value is escaped, and skill Markdown is
 * shown as plain text, never rendered.
 */

/** Escape a value for HTML text and quoted attributes. */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const UNAVAILABLE_NOTICE = `
    <p class="note">Some tool and skill details are unavailable right now. Please reload in a few minutes.</p>
`;

/** A readable type for one JSON Schema property, e.g. "string or null". */
function inputType(schema) {
  const type = schema?.type;
  if (Array.isArray(type)) return type.join(" or ");
  if (type === "array" && schema.items) {
    return `array of ${inputType(schema.items)}`;
  }
  if (type) return String(type);
  const variants = schema?.anyOf || schema?.oneOf;
  if (Array.isArray(variants) && variants.length) {
    return [...new Set(variants.map(inputType))].join(" or ");
  }
  return "any";
}

/** The inputs table of one tool, or a line saying it takes none. */
function inputsTable(inputSchema) {
  const inputs = Object.entries(inputSchema?.properties || {});
  if (!inputs.length) return "<p>No inputs.</p>";
  const required = new Set(inputSchema.required || []);
  const rows = inputs.map(
    ([name, schema]) =>
      `<tr><td><code>${escapeHtml(name)}</code></td>` +
      `<td>${escapeHtml(inputType(schema))}</td>` +
      `<td>${required.has(name) ? "required" : "optional"}</td>` +
      `<td>${escapeHtml(schema?.description)}</td></tr>`,
  );
  return (
    '<div class="inputs"><table><thead><tr><th>Input</th><th>Type</th>' +
    "<th>Required</th><th>Description</th></tr></thead>" +
    `<tbody>${rows.join("")}</tbody></table></div>`
  );
}

/** The Tools section, or "" when there is no tool to show. */
function toolsSection(tools) {
  if (!tools.length) return "";
  const items = tools.map(
    (tool) => `
    <h3><code>${escapeHtml(tool.name)}</code></h3>
    <p class="text">${escapeHtml(tool.description)}</p>
    ${inputsTable(tool.inputSchema)}`,
  );
  return `
    <h2>Tools</h2>${items.join("")}
`;
}

/** Skill text without its leading YAML frontmatter (name/description). */
function skillBody(text) {
  return String(text ?? "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

/** The Skills section, or "" when there is no skill to show. */
function skillsSection(skills) {
  if (!skills.length) return "";
  const items = skills.map(
    (skill) => `
    <h3><code>${escapeHtml(skill.name)}</code></h3>
    <p class="text">${escapeHtml(skill.description)}</p>
    <pre class="skill">${escapeHtml(skillBody(skill.text))}</pre>`,
  );
  return `
    <h2>Skills</h2>${items.join("")}
`;
}

/**
 * Build the self-contained GET /mcp page.
 *
 * @param {Object} page
 * @param {string} page.endpointUrl - absolute URL of this /mcp endpoint
 * @param {string} page.protocolVersion - MCP protocol version to state
 * @param {Array} [page.tools] - tools/list entries the host serves
 * @param {Array} [page.skills] - public skills as {name, description, text}
 * @param {boolean} [page.unavailable] - some details could not be loaded
 * @returns {string} the HTML document
 */
export function buildMcpDiscoveryHtml({
  endpointUrl,
  protocolVersion,
  tools = [],
  skills = [],
  unavailable = false,
}) {
  const parts = endpointUrl.replace(/\/mcp\/?$/, "").split("/");
  const serverSlug = escapeHtml(parts.filter(Boolean).pop() || "mcp-server");
  const safeUrl = escapeHtml(endpointUrl);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MCP Server — ${serverSlug}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,-apple-system,sans-serif;line-height:1.6;color:#1a1a2e;background:#f8f9fa;padding:2rem 1rem}
    .container{max-width:720px;margin:0 auto}
    h1{font-size:1.75rem;margin-bottom:.25rem}
    .endpoint{color:#6c757d;font-size:.9rem;word-break:break-all;margin-bottom:1.5rem}
    h2{font-size:1.25rem;margin:2rem 0 1rem;padding-top:1rem;border-top:1px solid #dee2e6}
    h3{font-size:1rem;margin:1.25rem 0 .5rem;color:#495057}
    p{margin-bottom:.75rem;color:#495057}
    pre{background:#1a1a2e;color:#e8e8e8;padding:1rem;border-radius:8px;overflow-x:auto;margin-bottom:1rem;font-size:.85rem;line-height:1.5}
    code{font-family:'SF Mono',SFMono-Regular,Consolas,'Liberation Mono',Menlo,monospace}
    p code{background:#e9ecef;padding:.15rem .4rem;border-radius:4px;font-size:.85rem}
    a{color:#0066cc}
    .note{background:#fff3cd;border:1px solid #ffc107;border-radius:8px;padding:1rem;margin-top:2rem;font-size:.9rem}
    .manifest{margin-top:1.5rem;font-size:.9rem}
    .text{white-space:pre-wrap;overflow-wrap:anywhere}
    .inputs{overflow-x:auto;margin-bottom:1rem}
    table{width:100%;border-collapse:collapse;font-size:.85rem}
    th,td{text-align:left;vertical-align:top;padding:.4rem .6rem;border-bottom:1px solid #dee2e6}
    pre.skill{white-space:pre-wrap;overflow-wrap:anywhere}
  </style>
</head>
<body>
  <div class="container">
    <h1>MCP Server</h1>
    <p class="endpoint">${safeUrl}</p>

    <h2>Connect Your AI Agent</h2>

    <h3>Claude Desktop</h3>
    <p>Add to <code>claude_desktop_config.json</code>:</p>
    <pre><code>{
  "mcpServers": {
    "${serverSlug}": {
      "type": "http",
      "url": "${safeUrl}"
    }
  }
}</code></pre>

    <h3>ChatGPT</h3>
    <p>In ChatGPT, go to <strong>Settings → Connectors → Create</strong> and enter:</p>
    <pre><code>Name: ${serverSlug}
URL:  ${safeUrl}</code></pre>
    <p><a href="https://developers.openai.com/api/docs/mcp/" target="_blank" rel="noopener noreferrer">OpenAI MCP docs →</a></p>

    <h3>Gemini</h3>
    <p>Add to Gemini CLI <code>settings.json</code>:</p>
    <pre><code>{
  "mcpServers": {
    "${serverSlug}": {
      "httpUrl": "${safeUrl}"
    }
  }
}</code></pre>

    <h3>Claude Code</h3>
    <pre><code>claude mcp add ${serverSlug} \\
  --transport http ${safeUrl}</code></pre>

${unavailable ? UNAVAILABLE_NOTICE : ""}${toolsSection(tools)}${skillsSection(skills)}
    <p class="manifest">View the <a href="./mcp.json">MCP manifest (mcp.json)</a> for available resources and tools.</p>

    <div class="note">
      <strong>Note:</strong> This endpoint accepts <code>POST</code> requests with JSON-RPC 2.0 payloads for MCP communication. Protocol version: ${escapeHtml(protocolVersion)}.
    </div>
  </div>
</body>
</html>`;
}
