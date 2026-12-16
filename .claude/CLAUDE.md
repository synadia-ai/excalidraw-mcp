# Synadia `vercel` branch: read this first

This is Synadia's deploy branch of the fork. It differs from upstream on purpose,
and some sections of the top-level `CLAUDE.md` (which mirrors upstream) don't
apply here:

- **"CSP: `esm.sh` allowed"**: not here. Nothing loads from esm.sh or any other
  CDN. Everything is bundled, and the CSP lists only this deployment's own origin
  (for drawing fonts under `/excalidraw-assets/`).
- **`export_to_excalidraw`**: removed. Export is local, in `src/export-menu.tsx`.

Every build runs `scripts/check-egress.mjs`, and the build fails if those
guarantees break. To merge newer upstream, or before changing anything marked
`SYNADIA(vercel)`, follow `.claude/skills/sync-upstream/SKILL.md`.
