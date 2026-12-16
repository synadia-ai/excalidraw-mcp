import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import type { Plugin } from "vite";

const isDevelopment = process.env.NODE_ENV === "development";

/**
 * Excalidraw dynamically imports 55 locale files (~1.6 MB). Everything is
 * inlined into one HTML file, so point every non-English locale at the English
 * one; the widget never sets langCode.
 */
function englishLocalesOnly(): Plugin {
  return {
    name: "synadia-english-locales-only",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!importer?.includes("@excalidraw/excalidraw/dist/")) return null;
      const m = source.match(/^\.\/locales\/([A-Za-z-]+?)-[A-Z0-9]{8}\.js$/);
      if (!m || m[1] === "en") return null;
      const fs = await import("node:fs");
      const dir = path.join(path.dirname(importer), "locales");
      const en = fs.readdirSync(dir).find((f) => /^en-[A-Z0-9]{8}\.js$/.test(f));
      return en ? path.join(dir, en) : null;
    },
  };
}

// SYNADIA(vercel): all dependencies are bundled into the single-file HTML.
// Upstream marks react / react-dom / @excalidraw/excalidraw / morphdom as
// externals loaded from https://esm.sh at runtime; we do not, so the widget
// makes no third-party requests and runs no code we did not build from the
// lockfile. scripts/check-egress.mjs enforces this after every build.
/**
 * Excalidraw appends https://esm.sh/@excalidraw/excalidraw@<ver>/dist/prod/ to
 * every font's URL list as a last-resort fallback. The widget CSP already
 * blocks it, but rewrite it to a reserved, unresolvable name (RFC 2606) so the
 * built file contains no CDN reference at all and check-egress can forbid one.
 */
function noCdnFallback(): Plugin {
  return {
    name: "synadia-no-cdn-fallback",
    transform(code, id) {
      if (!id.includes("@excalidraw/excalidraw/dist/") || !code.includes("https://esm.sh/")) return null;
      return { code: code.replaceAll("https://esm.sh/", "https://cdn-disabled.invalid/"), map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), englishLocalesOnly(), noCdnFallback(), viteSingleFile()],
  resolve: {
    alias: {
      "@excalidraw/mermaid-to-excalidraw": path.resolve(__dirname, "src/stubs/mermaid-to-excalidraw.ts"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify(isDevelopment ? "development" : "production"),
  },
  build: {
    sourcemap: isDevelopment ? "inline" : undefined,
    cssMinify: !isDevelopment,
    minify: !isDevelopment,
    // Inline every asset (UI fonts referenced from CSS) as data: URLs.
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    chunkSizeWarningLimit: 20_000,
    rollupOptions: {
      input: path.resolve(__dirname, "src/mcp-app.html"),
    },
    outDir: "dist",
    emptyOutDir: false,
  },
});
