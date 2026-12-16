#!/usr/bin/env node
// SYNADIA(vercel): build-time guard against third-party egress.
//
// Runs at the end of `pnpm run build` (scripts/build.mjs), so a Vercel deploy
// fails rather than shipping a widget or server that talks to anyone but us.
// Upstream (excalidraw/excalidraw-mcp) loads code and fonts from esm.sh and
// uploads diagrams to json.excalidraw.com; this branch must do neither.
//
// Checks, in order:
//   1. Our own source (src/, api/) contains no http(s) URLs except the
//      allowlist below.
//   2. The built widget (dist/mcp-app.html) loads nothing from elsewhere: no
//      import map, no <script src>/<link href>/CSS @import or url() pointing
//      off-box, and no known CDN host names anywhere in it.
//   3. The built server bundle has no known third-party upload endpoints.
//   4. Behaviour: start the built server in-process, list its tools and read
//      the widget resource, and check the tool set and the CSP the host will
//      enforce — no domains when no origin is known, only our origin when it is.
//      Also checks the widget URI is versioned by build and that the old
//      unversioned URI still serves the current widget.
//
// If an upstream merge trips this, fix the merge — do not widen the allowlist
// without a reason written next to the entry.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const fail = (msg) => failures.push(msg);

// ---------------------------------------------------------------- 1. source
const SOURCE_URL_ALLOW = [
  /^https?:\/\/www\.w3\.org\//, // XML/SVG namespaces, never fetched
  /^http:\/\/localhost[:/]/, // local dev server
];
// Files where a URL is only prose (comments) explaining what we removed.
const SOURCE_SKIP = new Set(["src/dev-mock.ts", "src/dev.tsx"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|css|html)$/.test(name)) out.push(p);
  }
  return out;
}

for (const file of [...walk(join(root, "src")), ...walk(join(root, "api"))]) {
  const rel = relative(root, file);
  if (SOURCE_SKIP.has(rel)) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    // Drop comments (but not the "//" in "https://"): prose may name what we removed.
    const code = line.replace(/(^|[^:])\/\/.*$/, "$1").replace(/^\s*\*.*$/, "").replace(/\/\*.*?\*\//g, "");
    for (const m of code.matchAll(/https?:\/\/[^\s"'`)<>]+/g)) {
      if (!SOURCE_URL_ALLOW.some((re) => re.test(m[0]))) {
        fail(`${rel}:${i + 1}: external URL in source: ${m[0]}`);
      }
    }
  });
}

// ---------------------------------------------------------------- 2. widget
const CDN_HOSTS = [
  "esm.sh", "unpkg.com", "jsdelivr.net", "cdnjs.cloudflare.com", "skypack.dev",
  "jspm.io", "fonts.googleapis.com", "fonts.gstatic.com",
];
const htmlPath = join(root, "dist", "mcp-app.html");
const html = readFileSync(htmlPath, "utf8");
// Tag-level checks apply to the document itself, not to strings inside the
// inlined bundle (Excalidraw's embeddable code carries <script src=...> text
// for tweet/reddit embeds; that only runs in a srcdoc iframe the CSP blocks).
const shell = html
  .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, "$1$2")
  .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, "$1$2");
const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");

if (/<script[^>]+type=["']?importmap/i.test(shell)) fail("dist/mcp-app.html: has an import map");
for (const m of shell.matchAll(/<script[^>]+\bsrc=["']?([^"'\s>]+)/gi)) fail(`dist/mcp-app.html: <script src=${m[1]}>`);
for (const m of shell.matchAll(/<link[^>]+\bhref=["']?(https?:[^"'\s>]+)/gi)) fail(`dist/mcp-app.html: <link href=${m[1]}>`);
for (const m of styles.matchAll(/@import\s+(?:url\()?["']?(https?:[^"')\s]+)/gi)) fail(`dist/mcp-app.html: CSS @import ${m[1]}`);
for (const m of styles.matchAll(/url\(\s*["']?(https?:\/\/[^"')\s]+)/gi)) {
  if (!/^https?:\/\/www\.w3\.org\//.test(m[1])) fail(`dist/mcp-app.html: CSS url(${m[1]})`);
}
for (const m of html.matchAll(/\b(?:import|from)\s*\(?\s*["'](https?:\/\/[^"']+)["']/g)) fail(`dist/mcp-app.html: ES module import of ${m[1]}`);
for (const host of CDN_HOSTS) {
  const re = new RegExp(`(^|[^a-z0-9.-])${host.replaceAll(".", "\\.")}`, "i");
  if (re.test(html)) fail(`dist/mcp-app.html: mentions CDN host ${host}`);
}

// ---------------------------------------------------------------- 3. server
const SERVER_FORBIDDEN = ["json.excalidraw.com", "esm.sh/"];
for (const f of ["dist/server.js", "dist/index.js"]) {
  const text = readFileSync(join(root, f), "utf8");
  for (const s of SERVER_FORBIDDEN) if (text.includes(s)) fail(`${f}: contains ${s}`);
}

// ---------------------------------------------------------------- 4. behaviour
const EXPECTED_TOOLS = ["create_view", "read_checkpoint", "read_me", "save_checkpoint"];
const sdk = (p) => pathToFileURL(join(root, "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm", p)).href;
const { Client } = await import(sdk("client/index.js"));
const { InMemoryTransport } = await import(sdk("inMemory.js"));
const serverMod = await import(pathToFileURL(join(root, "dist", "server.js")).href);

const store = { async save() {}, async load() { return null; } };

async function readWidget(origin) {
  if (origin) process.env.EXCALIDRAW_ASSET_ORIGIN = origin;
  else delete process.env.EXCALIDRAW_ASSET_ORIGIN;
  serverMod.setRequestOrigin?.(undefined);
  const server = serverMod.createServer(store);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "check-egress", version: "0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const { tools } = await client.listTools();
  const { resources } = await client.listResources();
  const res = await client.readResource({ uri: resources[0].uri });
  // Widget URI is versioned by build so hosts don't keep a stale copy, and
  // the unversioned upstream URI still resolves for diagrams in older chats.
  const toolUri = tools.find((t) => t.name === "create_view")?._meta?.ui?.resourceUri;
  if (resources.length !== 1) fail(`server: expected exactly 1 listed resource, got ${resources.length}`);
  if (!/^ui:\/\/excalidraw\/mcp-app-[0-9a-f]{12}\.html$/.test(resources[0].uri)) fail(`server: widget URI is not build-versioned: ${resources[0].uri}`);
  if (toolUri !== resources[0].uri) fail(`server: create_view points at ${toolUri}, listed widget is ${resources[0].uri}`);
  const legacy = await client.readResource({ uri: "ui://excalidraw/mcp-app.html" });
  if (legacy.contents[0].text !== res.contents[0].text) fail("server: unversioned widget URI does not serve the current widget");
  await client.close();
  await server.close();
  return { tools: tools.map((t) => t.name).sort(), content: res.contents[0] };
}

function cspDomains(content) {
  const csp = content._meta?.ui?.csp ?? {};
  return [...new Set(Object.values(csp).flat())];
}

{
  const { tools, content } = await readWidget(undefined);
  const extra = tools.filter((t) => !EXPECTED_TOOLS.includes(t));
  const missing = EXPECTED_TOOLS.filter((t) => !tools.includes(t));
  if (extra.length) fail(`server: unexpected tools ${extra.join(", ")} (review for egress, then add to EXPECTED_TOOLS)`);
  if (missing.length) fail(`server: missing tools ${missing.join(", ")}`);
  const d = cspDomains(content);
  if (d.length) fail(`widget CSP with no origin configured should allow nothing, allows: ${d.join(", ")}`);
  if (content.text.includes("<script>window.EXCALIDRAW_ASSET_PATH=")) fail("widget: asset path injected with no origin configured");
}
{
  const origin = "https://assets.example.test";
  const { content } = await readWidget(origin);
  const d = cspDomains(content);
  if (d.length !== 1 || d[0] !== origin) fail(`widget CSP with origin ${origin} should allow only it, allows: ${d.join(", ") || "(nothing)"}`);
  if (!content.text.includes(`window.EXCALIDRAW_ASSET_PATH="${origin}/excalidraw-assets/"`)) fail("widget: EXCALIDRAW_ASSET_PATH not injected");
}
delete process.env.EXCALIDRAW_ASSET_ORIGIN;

// ---------------------------------------------------------------- report
if (failures.length) {
  console.error(`\ncheck-egress: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error("\nSee .claude/skills/sync-upstream/SKILL.md for what this branch guarantees.");
  process.exit(1);
}
console.log("check-egress: OK — widget is self-contained, CSP allows only our origin, no third-party upload paths.");
