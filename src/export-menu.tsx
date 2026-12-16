/**
 * SYNADIA(vercel): local-only export for diagrams.
 *
 * Replaces upstream's "Open in Excalidraw" button, which uploaded the diagram
 * (encrypted) to json.excalidraw.com via the server. Nothing here leaves the
 * user's machine: files are handed to the MCP host with ui/download-file, or
 * the PNG is put on the clipboard.
 *
 * The PNG has the Excalidraw scene embedded in it (exportEmbedScene), so it is
 * both an ordinary image and an editable diagram: drop it onto excalidraw.com
 * (which opens files locally, without uploading) or any Excalidraw editor.
 */
import type { App } from "@modelcontextprotocol/ext-apps";
import { exportToBlob, exportToSvg, serializeAsJSON } from "@excalidraw/excalidraw";
import { useEffect, useRef, useState } from "react";

export type Scene = { elements: readonly any[]; appState?: Record<string, any>; files?: Record<string, any> | null };

const PSEUDO_TYPES = new Set(["cameraUpdate", "delete", "restoreCheckpoint"]);

function realElements(elements: readonly any[]): any[] {
  return elements.filter((el) => el && !PSEUDO_TYPES.has(el.type) && !el.isDeleted);
}

function exportAppState(scene: Scene, embedScene: boolean) {
  return {
    ...(scene.appState ?? {}),
    exportBackground: true,
    viewBackgroundColor: scene.appState?.viewBackgroundColor ?? "#ffffff",
    exportWithDarkMode: false,
    exportEmbedScene: embedScene,
  };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function pngBlob(scene: Scene): Promise<Blob> {
  return exportToBlob({
    elements: realElements(scene.elements) as any,
    appState: exportAppState(scene, true) as any,
    files: (scene.files ?? {}) as any,
    mimeType: "image/png",
    exportPadding: 20,
    // 2x for crisp images in docs and slides.
    getDimensions: (w: number, h: number) => ({ width: w * 2, height: h * 2, scale: 2 }),
  });
}

async function svgText(scene: Scene): Promise<string> {
  const svg = await exportToSvg({
    elements: realElements(scene.elements) as any,
    appState: exportAppState(scene, true) as any,
    files: (scene.files ?? {}) as any,
    exportPadding: 20,
  });
  return new XMLSerializer().serializeToString(svg);
}

function sceneJson(scene: Scene): string {
  return serializeAsJSON(realElements(scene.elements) as any, (scene.appState ?? {}) as any, (scene.files ?? {}) as any, "local");
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

type Format = "png" | "svg" | "excalidraw";

async function download(app: App, scene: Scene, format: Format): Promise<boolean> {
  const base = `diagram-${stamp()}`;
  let resource: { uri: string; mimeType: string; blob?: string; text?: string };
  if (format === "png") {
    resource = { uri: `file:///${base}.png`, mimeType: "image/png", blob: await blobToBase64(await pngBlob(scene)) };
  } else if (format === "svg") {
    resource = { uri: `file:///${base}.svg`, mimeType: "image/svg+xml", text: await svgText(scene) };
  } else {
    resource = { uri: `file:///${base}.excalidraw`, mimeType: "application/vnd.excalidraw+json", text: sceneJson(scene) };
  }
  const res = await app.downloadFile({ contents: [{ type: "resource", resource } as any] });
  return !res.isError;
}

async function copyPng(scene: Scene): Promise<boolean> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
  // Pass a promise so Safari keeps the user-activation from the click.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob(scene) })]);
  return true;
}

function DownloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 2.5v8" />
      <path d="M4.5 7.5L8 11l3.5-3.5" />
      <path d="M2.5 13.5h11" />
    </svg>
  );
}

export function ExportMenu({ app, getScene, compact }: { app: App; getScene: () => Scene | null; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canDownload = !!app.getHostCapabilities()?.downloadFile;
  const canCopy = typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 2500);
    return () => clearTimeout(t);
  }, [status]);

  if (!canDownload && !canCopy) return null;

  const run = async (label: string, fn: (scene: Scene) => Promise<boolean>) => {
    setOpen(false);
    const scene = getScene();
    if (!scene || realElements(scene.elements).length === 0) return;
    setStatus("Exporting…");
    try {
      setStatus((await fn(scene)) ? label : "Cancelled");
    } catch (err) {
      setStatus("Export failed");
      app.sendLog({ level: "error", logger: "Export", data: String(err) }).catch(() => {});
    }
  };

  return (
    <div className="export-menu" ref={rootRef}>
      <button
        className="app-button"
        title="Download or copy this diagram (stays on your machine)"
        onClick={() => setOpen((o) => !o)}
        style={{ display: "flex", alignItems: "center", gap: 5, width: "auto", padding: "0 10px" }}
      >
        <DownloadIcon />
        {!compact && <span style={{ fontSize: "0.75rem", fontWeight: 400 }}>{status ?? "Export"}</span>}
      </button>
      {open && (
        <div className="Island export-menu-popover" role="menu">
          {canDownload && (
            <>
              <button role="menuitem" onClick={() => run("Downloaded", (s) => download(app, s, "png"))}>
                Download PNG
                <small>image, editable in Excalidraw</small>
              </button>
              <button role="menuitem" onClick={() => run("Downloaded", (s) => download(app, s, "svg"))}>
                Download SVG
              </button>
              <button role="menuitem" onClick={() => run("Downloaded", (s) => download(app, s, "excalidraw"))}>
                Download .excalidraw
              </button>
            </>
          )}
          {canCopy && (
            <button role="menuitem" onClick={() => run("Copied", copyPng)}>
              Copy PNG to clipboard
            </button>
          )}
        </div>
      )}
    </div>
  );
}
