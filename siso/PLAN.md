# SISO Code: moving Agent Base onto T3

Shaan, 13 Oct: "keep their new thread functionality ... keep the org tree ... my agent zero is running on t3 code but
still running properly and it's got his own persistent kind of thing ... one for halo and all of the rest"; "there should
also be the HUD where I can see my context ... the compact switcher ... my plans and the five hour limit weekly limit and
my today's spend ... the highlighted beam around the edge".

Rule: our parts are new files under `apps/web/src/siso/` and `apps/server/src/siso/`, joined to T3 by a few marked
`SISO:` lines (listed in README.md), so T3's nightly updates still merge.

## 1. The org tree in T3's sidebar

- A "SISO" section above T3's shelves (Pinned, Active, ...): Agent Zero on top, then the folders and owners with their
  faces, exactly as Agent Base draws them. Data: Agent Base's `GET /api/org` on 127.0.0.1:5401 (needs CORS for :5490).
- Faces: `packages/halo-face` from Agent Base, copied in as a workspace package by a sync step (no hand edits).
- Click an owner: open its home thread (2), creating it the first time.
- Seam: one inserted line in `Sidebar.tsx` before the shelves.

## 2. Agents as T3 threads, persistent

- Each owner = a T3 project at its repo (`workspaceRoot`), with one pinned home thread named after the owner.
- Identity and memory come from the repo, as today: `AGENTS.md`/`CLAUDE.md`, `.agents/HANDOFF.md`, `.agents/memory/`.
  T3's Claude adapter leaves `settingSources` unset, and the SDK (0.3.276) then loads every source like the CLI, so a
  thread already reads the repo's `CLAUDE.md` (and `AGENTS.md` through its `@AGENTS.md`). No edit needed.
- The thread resumes the same Claude session each turn (T3 stores the native session id); Claude Code compacts inside it.
- Agent Zero first, beside the herdr one for a week; then HALO and the owners. Herdr stays until nothing calls it.

## 3. The HUD in T3's composer

- Keep T3's model and effort pickers. Add, from Agent Base's HUD: the context meter, the auto-compact level switcher, and
  an accounts popover (Claude, Codex, Research: each plan's 5-hour and weekly limits, today's spend), fed by Agent Base's
  node (`tokens.ts`, the HUD routes).
- The lit beam around the composer: our stylesheet on T3's `--shadow-composer` tokens; no T3 file edits.
- Seam: one slot in the composer footer.

## Order

1. Org tree section with faces (read-only, opens threads).
2. Agent Zero's home thread: his Claude session handed from siso-host to T3; a week beside herdr.
3. Composer HUD and beam.
4. HALO and the rest of the owners.
