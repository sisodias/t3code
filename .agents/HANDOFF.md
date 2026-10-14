# SISO Code: where work stands

Owner: AGENT-BASE seat (laptop, from 14 Oct). Plan: `siso/PLAN.md`; what comes over from Agent Base: `siso/PORT-MAP.md`.

## 14 Oct, midday (AGENT-BASE)

- Merged: #18/#19 plans in the context hover; #21 seat page (brief, task board, log, threads, seats under it);
  #22 auto-compact switch per Claude instance (`autoCompact` in the instance config, off by default: the SDK gets
  `autoCompactEnabled: false`, so only the Compact button or a thread's own point compacts); #23 Haiku threads compact
  at 100k unless the thread sets a point; #24 `POST /api/siso/compact` lets a seat compact itself (session id ->
  thread, queues `/compact` + resume prompt behind its turn). `self-compact go` uses it when there is no herdr pane
  (siso-harness-lab #8, siso-skills-hub #4). Claude sub-agent definitions have no auto-compact field.
- Proof of self-compact on laptop-8a9417b5 headless: Haiku thread, "Context compacted 31.9K -> 3.11K tokens", resume
  prompt answered.
- Registry regroup (10:00 list) applied via `POST /api/registry`; backups in `~/.local/state/agent-base/backups/*-before-1000-regroup`.
  The empty agents-hub stub is parked as AGENTS-HUB-STUB in Unassigned (no delete op). Seat order inside a group
  follows `/api/agents` order (OrgTree, Agent Zero's file); `/api/order` did not change it.
- Next: install, hub board on ECOSYSTEM's seat page, group view, then PORT-MAP B1 Tokens onward.

## 14 Oct, later (AGENT-BASE, now a SISO Code thread)

- Merged: #14 Compact chip is opt-in (cause: T3's resume-compaction armed itself on Claude threads >100k tokens idle past
  the prompt-cache TTL, so Send ran /compact first); #15 version chip + one-click Update (`/api/siso/version`,
  `/api/siso/update` -> `siso/update.sh`, builds main in `_data/worktrees/siso-code/release`); A0's #16 org chart.
- Agent Base: #183 `parent: null` + nav:false sticks (registry lifted: agent-base, ui-hub, clients top level; siso-agency
  nav false); #184 web UI retired (5401 pages 302 to :5490; /api unchanged; slot ports and `AB_WEB_UI=1` keep the old UI).
  Deployed with `tools/ab-switch` (do not wrap it in `heavy`; it nests).
- Installing from inside a SISO Code thread kills that thread's turn (provider is a child of com.siso.code). Install as
  the last action, detached: `_data/agent-base/post-install-check.sh <tag>` (writes install-check.txt), or the Update chip.
- Headless check recipe: release tarball on a spare port with `serve --base-dir` on a migrate-dev-db copy; Playwright
  routes 127.0.0.1:5401 adding CORS for that origin (Agent Base only allows :5490).
- Open: A0's tree shows Donga Hethong and Harness as empty folders (seats placed in sub-workspaces); the top-left
  "dropdown" was Agent Base's own window, now redirected to SISO Code.

## 14 Oct

- Done: #10 Library starts shut with its own icon; PORT-MAP; `siso/release.sh install` builds, publishes and installs the
  laptop copy (`siso/install-laptop.sh [tag]` installs a published one).
- The fork's GitHub CI never runs (T3's workflows wait for runners we lack). Proof is local: `tsc-rs --noEmit` in
  `apps/web`, then the production build in `release.sh`.
- `vp lint` on `siso/OrgTree.tsx` flags our `siso-org__*` classes (shadcn/no-unknown-classes) and native `title`s; known,
  not yet fixed.
- Building elsewhere: branch `siso/nav-orb-context` (composer HUD, orb border, auto-compact point, voice). When its PR
  appears: review, merge, `siso/release.sh install`.
- Next from PORT-MAP: 6 accounts popover, 7 needs-you bell.
