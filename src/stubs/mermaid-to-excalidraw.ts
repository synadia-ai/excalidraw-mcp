// SYNADIA(vercel): stand-in for @excalidraw/mermaid-to-excalidraw.
// The real package pulls in mermaid, elkjs, cytoscape and katex (~5 MB), which
// would all be inlined into the single-file widget. It is only used by the
// editor's "Mermaid to Excalidraw" dialog and by pasting Mermaid text, neither
// of which matters for model-driven diagrams. Excalidraw catches the error.
export async function parseMermaidToExcalidraw(): Promise<never> {
  throw new Error("Mermaid import is not available in this build");
}
export default { parseMermaidToExcalidraw };
