---
name: sync-upstream
description: Merge newer excalidraw/excalidraw-mcp upstream into Synadia's `vercel` deploy branch while keeping its no-third-party-egress patches intact. Use when updating the fork, pulling upstream, or resolving conflicts on the vercel branch.
---

# Syncing upstream into the `vercel` branch

## What this repo is

`synadia-ai/excalidraw-mcp` is a fork of `excalidraw/excalidraw-mcp`, deployed on
Synadia's Vercel account and registered as an MCP connector. Staff might work
with agents on internal confidential designs, so **diagram content must not
reach any party other than the MCP host and this Vercel deployment.**

Branches:

- `main`: an exact mirror of upstream. Fast-forward only. Never commit to it.
- `vercel`: `main` plus Synadia's patches. This is Vercel's production branch.
  It is updated by **merging** `main` into it (not rebasing), so the deploy
  branch is never force-pushed and its history records what was deployed.

## The invariants (what the patches guarantee)

1. **The widget is self-contained.** React, Excalidraw, morphdom and the CSS/UI
   fonts are bundled into `dist/mcp-app.html`. Upstream loads them from
   `https://esm.sh` at runtime, which means a third party serves code that runs
   with the diagram in memory.
2. **The widget's CSP lists no third-party domains.** It lists only the
   deployment's own origin, which serves Excalidraw's drawing fonts from
   `/excalidraw-assets/`. If no origin is known, the CSP lists nothing.
3. **No upload path.** Upstream's `export_to_excalidraw` tool (which POSTs the
   diagram to `json.excalidraw.com`) is removed. Export happens in the widget
   via the MCP Apps `ui/download-file` request or the clipboard
   (`src/export-menu.tsx`).
4. **No outbound links in the editor menu** (upstream links to excalidraw.com,
   GitHub, X, Discord).

`scripts/check-egress.mjs` enforces 1–3 and runs at the end of every
`pnpm run build`, including Vercel's. **If it fails, the merge is wrong. Fix the
merge. Don't loosen the check** unless there's a real reason, and if there is,
write that reason next to the allowlist entry.

## The patches

Every patched spot is marked with a comment containing `SYNADIA(vercel)`. List
them with:

```sh
git grep -n 'SYNADIA(vercel)'
git diff main...vercel --stat
```

| File | Patch | Intent |
|---|---|---|
| `vite.config.ts` | No `external`/`paths`; `englishLocalesOnly`, `noCdnFallback` plugins; mermaid alias; `assetsInlineLimit` | Bundle everything. Keep the single file a sensible size (~3.7 MB): drop the mermaid stack (~5 MB) and non-English locales (~1.6 MB). Rewrite Excalidraw's built-in esm.sh font fallback to an unresolvable `.invalid` host. |
| `src/mcp-app.html` | Import map deleted | Same as above. |
| `src/global.css` | `@import` of Excalidraw CSS and font `url()`s point into `node_modules` instead of esm.sh; export menu styles appended | Vite inlines them as data: URLs. |
| `src/stubs/mermaid-to-excalidraw.ts` | New | Stand-in for the mermaid importer. |
| `src/server.ts` | `assetOrigin()` / `setRequestOrigin()`; resource handler injects `window.EXCALIDRAW_ASSET_PATH` and sets CSP to `[origin]` or `[]`; `export_to_excalidraw` tool removed; one sentence added to `create_view`'s result telling the model about the Export button | Invariants 2 and 3. |
| `src/server.ts` (widget URI) | `widgetVersion()`; `resourceUri` is `ui://excalidraw/mcp-app-<sha256[:12] of dist/mcp-app.html>.html`; the read callback is shared with an unlisted `ResourceTemplate` (`ui://excalidraw/mcp-app{suffix}`) that serves the current widget for any older URI | Mostly theoretical for Claude. It helps hosts that cache a widget by URI across conversations, and does no harm. Claude doesn't do that: it keeps the connector's tool definitions, and so the widget URI, for the life of a conversation. Tested on 2026-12-16: an existing chat kept the old widget after this shipped, even after a tool refresh, while new chats load the current widget with or without it. Older URIs still resolve, so diagrams in earlier chats render. Generic, so a fair one to offer upstream. |
| `api/mcp.ts` | Calls `setRequestOrigin(url.origin)` | Fonts are served from whichever host the connector is registered at. |
| `src/main.ts` | Serves `/excalidraw-assets` and defaults the origin to localhost | Same behaviour for local runs. |
| `src/mcp-app.tsx` | `ShareButton`/`shareToExcalidraw`/social icons removed; `<ExportMenu>` in the three places they were; `MainMenu` uses default items only | Invariants 3 and 4. |
| `src/export-menu.tsx` | New | Download PNG (with the scene embedded, so it's editable), SVG, `.excalidraw`; copy PNG. Hidden items when the host lacks `downloadFile` or the clipboard. |
| `src/dev-mock.ts` | Mock `downloadFile`/`getHostCapabilities`; export mock removed | Dev UI keeps working. |
| `scripts/build.mjs` | Copies Excalidraw's `dist/prod/fonts` to `dist/excalidraw-assets/fonts`; runs the check | |
| `scripts/check-egress.mjs` | New | The guard. |
| `vercel.json` | Rewrite `/excalidraw-assets/:path*` → `/dist/excalidraw-assets/:path*`, plus a cache header | Static font serving. |
| `package.json` | `pnpm.ignoredBuiltDependencies` | Says on purpose that ext-apps's `prepare` script (its own dev build and husky) and esbuild's `postinstall` (an optional binary check) stay blocked under pnpm 10. Neither is needed, since esbuild finds its binary through its optional platform package. JSON has no comments, so this table is the marker. If upstream adds a dependency whose install script really is needed, list it under `onlyBuiltDependencies` instead, with a reason. |
| `package.json` | `@modelcontextprotocol/ext-apps` `~1.3.2` | `downloadFile` arrived in 1.1.2. 1.4+ needs `@modelcontextprotocol/sdk` ≥1.29, but `mcp-handler@1.0.x` pins sdk 1.25.2. Revisit when upstream moves to mcp-handler 2 / SDK 2. |

## Procedure

1. Start from a clean tree on `vercel`. Add the upstream remote if it's missing:
   `git remote add upstream https://github.com/excalidraw/excalidraw-mcp.git`
2. `git fetch upstream && git checkout main && git merge --ff-only upstream/main && git push origin main`.
   If that isn't a fast-forward, someone committed to `main`. Stop and ask.
3. `git checkout -b sync/upstream-$(date +%Y%m%d) vercel && git merge main`.
4. Resolve conflicts **by intent, using the table above**, not by picking a
   side wholesale. Typical cases:
   - Upstream changed the esm.sh version or added a new external (in
     `vite.config.ts`, `mcp-app.html` or `global.css`): drop the external and
     make sure the package is a dependency in `package.json` so it's bundled.
   - Upstream touched the CSP block in `server.ts`: keep ours (`domains`
     derived from `assetOrigin()`), and carry over any *new* non-domain fields
     (e.g. `permissions`) that upstream added.
   - Upstream changed or re-added the share/export button or
     `export_to_excalidraw`: keep it removed and wire any new UI spot to
     `<ExportMenu>`.
   - Upstream added a new server tool: `check-egress` will report it as an
     unexpected tool. Read the tool. If it makes no outbound requests, add it to
     `EXPECTED_TOOLS` with a comment. If it does, stop and ask.
   - Upstream bumped `@excalidraw/excalidraw`: check that the
     `ASSETS_FALLBACK_URL`/esm.sh rewrite and the locale filename pattern in
     `vite.config.ts` still match (the check fails if esm.sh survives), and
     that the font file names in `global.css` still exist.
   - Upstream bumped `@modelcontextprotocol/ext-apps` or `mcp-handler`: check
     the peer-dependency note in the table, then run `pnpm install`.
5. `pnpm install && pnpm run build`. It must finish with `check-egress: OK`.
6. Smoke-test the UI with `pnpm run dev:ui`: a diagram renders, Export →
   Download PNG works with the mock host, and fullscreen Edit opens.
7. Update this table if a patch moved or changed shape.
8. Push the branch and open a PR **into `vercel`**. Vercel builds a preview.
   Don't push to `vercel` directly.

## Deploys and existing chats

Claude keeps the widget a conversation started with. After a deploy, new chats
get the new widget, but existing chats keep running the old widget against the
new server. That's useful, because a deploy doesn't swap the UI out from under
someone mid-task. It also means the widget/server contract has to stay
backward-compatible:

- Don't rename or remove the app-only tools the widget calls (`read_checkpoint`,
  `save_checkpoint`), or change their argument or result shapes incompatibly.
  Add new tools instead, and keep the old ones until old widgets have aged out.
- Every widget URI must keep resolving, which the `ResourceTemplate` covers.
- After a deploy that changes the widget, test in a **new** chat. An existing
  chat will still show the old one.

## Rules

- Never commit to `main`. Never force-push `vercel`.
- Keep Synadia changes inside `SYNADIA(vercel)`-marked spots or new files, so
  conflicts stay small. Generic improvements (e.g. the export menu, an env
  toggle for the upload tool) are good candidates to offer upstream, which
  shrinks this patch set.
- Diagram content must not reach a third-party service, whether through code,
  logging, analytics or error reporting. If an upstream change adds any such
  path, treat it as a blocker.
