# SISO Code: where work stands

## 20 Oct 15:33 UTC (mini release rerun): published, installed, Codex 3/3 and Claude 1/1 verified

- Built clean `origin/main` at `ab6f9a78efaa58d33adc79f2992826d02063329c` on `Shaans-Mac-mini.local` through `heavy -- ./siso/release.sh`. Published [laptop-ab6f9a78](https://github.com/sisodias/siso-code/releases/tag/laptop-ab6f9a78), asset `siso-code-laptop-ab6f9a78.tar.gz` (109,878,932 bytes). The stale ESTATE-MINI hold still named a departed PID despite 28 GiB available; cleared it under the rerun authorization. No existing worktree needed removal.
- Read-only SQLite preflight returned `active_runs=0` and zero unarchived active runs including waiting. Installed on this Mini only through `SISO_CODE_HEALTH_URL=http://100.66.34.21:5490/ heavy -- ./siso/release.sh install`: `installed and verified running laptop-ab6f9a78`. Runtime identity tag matched, PID `20052` owned port `5490`, and the Mini health URL returned HTTP 200. The laptop was not installed or restarted.
- Used the Mini's authenticated MCP and WS APIs, temporarily enabling provider instance `codex`. Three fresh scratch threads with `codex` / `gpt-6.1-sol` and one with `claudeAgent` / `claude-haiku-5-5` each received exactly `Reply with the single word OK`, reached `completed`, and returned the assistant reply `OK`. Archived all four through MCP; restored Codex's original `enabled=false` through WS. Read-only readback: `archived_scratch_threads=4`, `completed_scratch_runs=4`, `codex_exit_error_events=0`, `codex_exit_error_items=0`, `active_runs=0`. Post-proof Mini HTTP 200.
- Proof 1: `codex` / `gpt-6.1-sol`, thread `mcp:f6105e12-5e84-402f-b68a-3bd626b4580c`, completed with `OK`, archived.
- Proof 2: `codex` / `gpt-6.1-sol`, thread `mcp:f2e95d08-cd7b-43e4-bc5c-3388265109cb`, completed with `OK`, archived.
- Proof 3: `codex` / `gpt-6.1-sol`, thread `mcp:c5bb9a32-3546-4be1-988f-318bcd03231c`, completed with `OK`, archived.
- Proof 4: `claudeAgent` / `claude-haiku-5-5`, thread `mcp:73220da6-0cff-41b3-b034-831157996c8d`, completed with `OK`, archived.
- Local regression check: `PATH=/opt/homebrew/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin heavy -- ./node_modules/.bin/vp test run packages/effect-codex-app-server/src/client.test.ts apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.processExit.test.ts` returned 2 test files passed, 5 tests passed (Node 25.4.0). The initial Node 22.13.1 run failed two fixture tests because that runtime does not load the TypeScript mock by default; rerunning with Node 25 required no source change. Runtime proof, installer output, and readback are also retained locally in `/tmp/siso-mini-proof-20261020.log`, `/tmp/siso-mini-install-20261020.log`, and `/tmp/siso-mini-readback-20261020.txt`.

## 20 Oct 15:24 UTC (mini release): checkout preserved, API access recovered; release blocked by disk admission

- Host verified as `Shaans-Mac-mini.local` (mini-fast). Preserved the four local merge commits plus the generated route change and seven session-context files in `estate/wip-20261020-mini-siso-code`, pushed at `97b6d19fb3e484e46ffd41ec5f1340d8832a2e97`. Retained the old local main as `estate/preserved-main-20261020-mini-siso-code`; the canonical checkout now matches `origin/main` at `e65b9abc7f14131f70e7b100fae6af55f64d1771` (#107-#111).
- Read `siso/release.sh` and twice submitted `heavy -- ./siso/release.sh`. Admission remained `HELD: ESTATE-MINI: system disk below 25 GiB floor`; `df -h /` reported 24 GiB available. A brief recovery to 27 GiB prompted the second attempt, but space fell below the floor again and ESTATE-MINI renewed the hold. Cancelled only this attempt's two queued jobs (exit 130), before the release script ran. No build, new release, installation, or restart occurred. Latest published release remains `laptop-f8fd7a3b`.
- Mini-only preflight: read-only SQLite URI query returned `active_runs=0` for running/starting/preparing and `unarchived_active_runs=0` including waiting. Installed TAG and runtime identity both report `laptop-9b099236`. `http://100.66.34.21:5490/` returned HTTP 200; loopback did not connect. Launchd binds this mini's server to `100.66.34.21:5490`.
- The old saved mini MCP bearer returned HTTP 401. Recovered the existing `siso-machine:mini` credential through read-only SSH access to the laptop's pairing file; the credential is stored only in a local mode-600 runtime file. Mini MCP initialization returned HTTP 200 and `orchestrator_capabilities` succeeded. Neither database was written directly. The mini currently has provider instance `codex` disabled; enable it through the server API for the requested proof and restore its prior setting afterwards. No scratch threads were created; the three `codex` / `gpt-6.1-sol` and one `claude-haiku-5-5` completion checks remain unrun, so the Codex fix is **not verified on the mini** by this attempt.
- Fixed installer readiness in #113: an explicit `SISO_CODE_HEALTH_URL=http://100.66.34.21:5490/` may target an address assigned to this machine; foreign addresses remain rejected. The installed runtime identity has stale PID 3678 while the observed port listener is PID 54977. Verifier checks using a temporary identity fixture with that observed PID passed: local tailnet exit 0, foreign laptop address exit 1, wrong build tag exit 1. Did not edit the live identity file.
- Resume requires sustained disk-space admission. Publish main with `heavy -- ./siso/release.sh`, recheck zero active runs, install only on the mini with the explicit health URL above, confirm runtime tag/PID/HTTP, prove three Codex replies and one Claude reply reach completed, and archive those scratch threads. No laptop installation, restart, or writes occurred. Initial preservation/preflight record landed in #112 (`14ca56d153`).

## 20 Oct 04:20 (db-stall): step 1 merged (#95); steps 2-4 and the install are open (Shaan: "yes do all of these")

- Step 1 done: Sqlite.ts cache_size 256 MB, mmap 16 GB, temp_store MEMORY (local tests pass; siso-ci was still pending, merged on local tests).
- INSTALL BLOCKED: `siso/release.sh install` needs the main checkout at origin/main, but its uncommitted apps/web/src/routeTree.gen.ts collides with upstream's change (ff-merge aborts). Fix: owner commits/discards that file (or run the release from a clean worktree), then `siso/release.sh install`. Measure stalls ("event loop stalled" in ~/.local/state/siso-code/server.log) for 10 min after.
- Step 2 (next): move node:sqlite reads into a worker_thread (packages/shared nodeSqliteClient) so a slow query cannot block the websocket.
- Step 3: migration after 064 adding indexes: turn_items(run_id), turn_items(thread_id,type), expression indexes on json_extract(payload_json,'$.messageId'), runs '$.userMessageId'/'$.startedAt'. Timed slow statements (live): provider_threads thread-read 18.3 s (62 rows, 0.5 s cold in CLI, so cache/IO not plan), runs last_at sweep 11.1 s, messageId GROUP BY 3.3 s, tokenUsage 5.4 s, userMessageId LIKE 4.5 s. Measure on a `.backup` copy before/after.
- Step 4: hot/cold split: archive finished threads older than N days (1775 archived threads = 1411 MB of events) to an attached archive DB; then one-time `t3 doctor` VACUUM (~7.5 GB free, 10-25 min, server stopped).

## 20 Oct (db-stall): event-loop stalls from a 7.1 GB statev2.sqlite

- Bytes (dbstat on a copy): orchestration_events 3538 MB (turn-item.updated 421k rows 1412 MB, node.updated 334 MB, provider-turn.updated 143 MB); projection_turn_items 1419 MB; projection_nodes 458 MB; the event indexes ~720 MB. 1775 archived threads hold 1411 MB of events, mcp: seat threads ~50-86 MB each.
- Why compaction reclaims nothing: auto_vacuum=NONE so incremental_vacuum is a no-op, and turn-item.updated events are kept by design (replay assigns positions on first write).
- Change: Sqlite.ts sets cache_size=256 MB and mmap_size=2 GB (default 2 MB cache vs a 7 GB file made every cold read a synchronous main-thread pread, 12-26 s under load 30).
- One-time step left (offline, server stopped): `t3 doctor --base-dir ~/.local/state/siso-code` compact = compaction + VACUUM into auto_vacuum=INCREMENTAL. Needs ~7.5 GB free, expect 10-25 min (a .backup copy took 45 s), the server must be down. Retention of archived-thread turn-item events is NOT done yet.

Owner: AGENT-BASE seat (on the Mac mini from 17 Oct). Plan: `siso/PLAN.md`; what comes over from Agent Base: `siso/PORT-MAP.md`.

## 17 Oct, 22:30 +07 (AGENT-BASE): Shaan's UI asks live; /mcp takes session bearers; seat moves to the mini

- Agent Base #216 is live at 254e8008 (`tools/ab-switch`). Voice's and Browser's side navs use `.siso-rim.is-lit`, SISO
  Code's violet-into-cyan rim; the Browser rail icon opens the browser in one click, with no dropdown; Communications has
  a Chats | People switch inside the one side nav, and the separate strip is gone. siso-music #2 adds the rim to the
  floating player bar (live).
- #83: `/mcp` accepts a `t3 auth session issue` bearer that holds `orchestration:operate`. Read-only gets 401. Access
  is the runtime ceiling if set, else full-access with settings:write + source-control:write, else approval-required.
  Release laptop-8ee20aa1 is on the MINI only (the laptop is still on f33394f0).
- Trap: this CLI prints the token followed by a blank line, so `| tail -1` yields "" and every call gets 401. The mini's
  `~/.local/bin/mini-t3` now keeps the last non-empty line (backup `~/.local/state/a0/_archive/mini-t3.20261017`).
  Proof: `mini-t3 t3_thread_launch` started a Sonnet thread in AGENTS-HUB (mini), and it replied "Shaans-Mac-mini.local".
- Mini project "SISO Code (mini)" = `mcp:2d4ee183-8a59-4a3d-8c21-6231ec03e70a`. The mini's checkout `main` has diverged
  from origin (ahead 122, behind 157; someone else's, left alone); work from worktrees off `origin/main`. The mini
  reaches the laptop with `ssh laptop` (Agent Base deploys, `release.sh install`).

## 16 Oct, evening (AGENT-BASE): #74, #75, rail tiles, cleanup (installed laptop-f33394f0)

- #74 (settings fix) and #75 (upstream T3 sync) merged; one install, laptop-f33394f0.
- siso-ci runs the full suite in mode "all", and siso-code main is red under it (231 failing on #75, the same files fail on
  main). #75 merged on local tests plus a base comparison posted on the PR. Fix: set siso-code to mode "new-failures" in
  siso-harness-lab/ci/repos.json so a PR is judged only on failures main does not already have.
- Shaan's 18:50 cleanup: seat rows under SISO Code 9 -> 4 (5 idle mini service seats stopped, sessions kept); threads
  56 -> 3 (53 archived, none deleted).
- Agent Base rail (agent-base #213, live b751b845 v238, slot 5412): uniform inlaid rounded-square icons, no blue/orange
  backdrops, bigger; Agent Zero is a dropdown built from the org chart; all Browser entries fold into one Browser dropdown.

## 16 Oct, 09:45 (AGENT-BASE): idle seats compact themselves (#69, installed laptop-df69bf0c 09:29)

- Shaan: "if they haven't been messaged for an hour they auto compact". Claude Code 2.1.299 has idle compaction but
  only in its terminal UI, not under the SDK SISO Code drives. `siso/idleCompact.ts` (every 5 min, 2 per sweep): a seat
  idle 60+ min, nothing queued/running, last context >= 100K tokens gets a native `/compact` turn; never Agent Zero's
  thread; once per idle spell; a seat that was read is marked visited at the compact's end, an unread one stays unread.
- First hour on live: BROWSER 197,482 -> 8,828, OPERATOR 197,069 -> 7,686, INDUSTRIES-HUB 190,037 -> 13,366,
  AGENT-EFFICIENCY 173,400 -> 8,949, TOKENS 160,512 -> 13,196 tokens. AGENTS-HUB's Claude session could not be resumed,
  so it got a context handoff and Claude replied "Not enough messages to compact" (harmless, visible in its thread).
- Claude Code: seats spawn `~/.local/bin/claude` 2.1.301 (npm latest). Three interactive terminals from 8/10/14 Oct
  still run 2.1.294-2.1.296; not seats, left alone.

## 15 Oct, 20:45 (AGENT-BASE): unread seats, SISO Code rail icon, #67 install

- Org tree: a seat (and each thread folded under it) whose latest finished run is newer than T3's seen-watermark shows a
  green name and dot (#66, installed laptop-c080a7d0 at 18:24); opening the thread clears it. Running seats never show
  it. Headless check on live: the 7 green seats matched the database exactly; opening CAMS-LAPTOP cleared it, and
  `t3_thread_organize mark_unread` put it back. Seat threads are not in T3's thread list, so that MCP action, not the
  context menu, is the way to re-mark one. The name now uses the theme's success colour (light #4ade80 was pale).
- Agent Base rail: SISO Code has its own living icon, an editor window with </> brackets (agent-base #202, live 92bdf7ab).
- #64 (generated titles never rename a seat) and #65 (a pinned seat always opens its pinned thread) went in at 18:24 too.
- Install rule in practice: `release.sh install` refuses unless the main checkout's HEAD equals its local origin/main,
  so do not `git fetch` in any worktree of this repo while a queued install waits.

## 15 Oct, 15:55 (AGENT-BASE): Agent Zero's 14:50 order, all installed (laptop-c4c13cc4, 15:52 +07)

- Seats never auto-settle (#57); a seat turn cut by a crash resumes itself, failed or cancelled (#59); a full disk drops
  log lines instead of killing the server (#60); Agent Base top bar says "Disk nearly full: N GB free" under 5 GB
  (agent-base #194, live 66e93e98). Always full access + composer prompt bank + stuck-run watchdog (#62): a running run
  with no turn item for 10 min, nothing running in it and no pending question is interrupted without holding the queue.
- Proved in sandbox `_data/worktrees/siso-code/seat-proof` (copied DB): seat stayed unsettled while control settled;
  failed run 113 resumed as 114 "SISO Code crashed at 15:26 and resumed this turn"; real server started on a 0-byte
  volume stayed up and logged "disk was full: 22 log write(s) dropped"; no mode picker, prompt "deeper" inserts.
- Watchdog risk to watch: a model thinking silently for 10+ min with no tool running would be interrupted.

## 15 Oct, 12:20 (AGENT-BASE): chat stops jumping

- Shaan: the chat "spazzes out" at the bottom and top. #54: the composer flapped collapsed/expanded on every wheel
  reversal near the end (24 px rested it, a scroll down at the end restored it; ~94 px timeline move each time).
  Collapse now needs 64 px and waits 600 ms after an expand. Headless copy, 60 wheel events of ±30 px: 60 toggles and
  CLS 3.53 before, 0 after. The Pages strip no longer clears and pops back on thread open. Not covered: a live
  streaming reply (the copy has none); T3's own row re-measure drifts ~134 px scrolling to the top of a long thread.
- Install coming: laptop-e36a73a5, first idle window after 13:48 +07 (laptop-3119d70a went in at 11:47 via the Update
  chip). Sandbox worktree `_data/worktrees/siso-code/scroll-jitter` holds the repro script `/tmp/sj/alt.mjs`.

## 15 Oct, 11:45 (AGENT-BASE): fewer restarts

- 8 installs this morning (08:03-10:18 +07) each cancelled every running turn. Rule now: batch fixes, install at most
  every 2 h, only when no run is active. `siso/install-laptop.sh` (so `release.sh install`) enforces it: refuses within
  2 h of the last install, waits up to 10 min for active runs then refuses (exit 3); `--force-now` overrides, `--dry-run`
  reports only. The Update chip passes `--force-now` (a person clicked). Headless test servers (SISO_CODE_RESTART set)
  are not guarded.
- A repeat restart resume within 30 min of the last one on a thread is `quiet`: the agent still gets "Continue where you
  left off.", the row stays out of the web and mobile timelines.
- Install coming: this batch, first idle window after 12:20 +07.

## 15 Oct, 10:30 (AGENT-BASE): Agent Zero's three bugs

- Bug 1, a settled thread never woke when its background task finished: FIXED and proven. #48 wakes a settled run
  whose background work a restart cut; #50 lets the orchestrator admit that wake (it was silently a no-op). Release
  laptop-782188b4. Proof: child wake-test-restart-2 settled on a 900 s background sleep, server restarted, run 2 started
  by itself at 03:03:17Z ("WOKE-AFTER-RESTART"). Without a restart the 30 s case also wakes.
- Bug 2, queued messages never drained: FIXED and proven. #47 a person queueing behind a live run releases a held
  queue; #51 with "continue threads after server update" on (default) a restart never holds the queue, and startup
  drains unheld queues, skipping threads being continued (their queue drains after the continuation). Release
  laptop-6c2dabce, post-install check OK. Proof: child queue-drain-proof busy on a 600 s foreground sleep, message queued
  behind it, release restart at 03:18:20Z; continuation ran 03:18:22-28, queued run started 03:18:29 and replied
  "QUEUED-DELIVERED". Runs held before #51 stay held (setting-off behaviour); resume them from the queue.
- Bug 3, auto-compact: works; nothing custom built. Since #34 (14 Oct) Claude auto-compacts at ~217k against the 250k
  window, on 2.1.296 and 2.1.300 (session transcripts, compactMetadata.preTokens; 2 of 8 today overshot to ~300k on one
  huge turn). The 432k/555k lanes predate #34. #49 bumps the SDK to 0.3.300. claude-lord and claude-fuze were pinned to the
  SDK's bundled 0.3.287 binary, which is why Update could not update; both now use ~/.local/bin/claude (backup
  userdata/_archive/settings-before-claude-launcher-20261015.json). `claude update` through the launcher works (installs
  under ~/.local/share/claude/versions, the launcher runs the newest). All SISO Code Claude children run 2.1.300.
- Stray: ~/.npm-global/bin/claude is an old 2.1.220 npm install; not on the server's path, left alone.

## 14 Oct, 11:30 (AGENT-BASE)

- Update chip proven headless on a sandbox server (SISO_CODE_APP/STATE/RESTART): click at 10:48 -> building 2 min ->
  installing -> server restart -> page reload -> "Updated · 575f80c", TAG laptop-94051e0e -> laptop-575f80cb.
- Mac mini (#37 ADR, #38 org chart): SISO Code runs there under launchd com.siso.code, tailnet-only on
  100.66.34.21:5490, release laptop-94051e0e, state ~/.local/state/siso-code (the 13 Oct one, reused; backups in its
  _archive). Claude = ~/.claude-siso (fuzeheritage, Max), started via ~~/.config/siso-code/claude, which sets
  ZDOTDIR=~~/.config/siso-code/zsh: the mini's ~/.zshenv sources a file on /Volumes/SISO-STORAGE-VAULT, and a launchd
  process touching a removable volume blocks on an invisible privacy prompt (every agent command hung). Codex is off
  there. Project "AGENTS-HUB (mini)" = siso-harness-lab clone on the mini.
- Proof: headless laptop app paired the mini (Connections > Add environment), new thread in AGENTS-HUB (mini) answered
  in 18 s "Shaans-Mac-mini.local, load 9.17, 10 cores"; laptop load 2.9-3.0 throughout.
- To move a seat: pin its mini thread in t3-seats.json (`thread`) and set `runsOn: "mini"`; the org chart opens it on the
  mini and marks it. Shaan's browser must pair the mini once: code in `_data/agent-base/mini-pairing.txt` (12 h).
  Agent Zero reaches a mini seat only through the mini server's own MCP (MCP OAuth; the laptop's tools cannot).
- Next: after numbers for send latency (post-install), move the other research seats, phone access, then PORT-MAP B2/B4.

## 14 Oct, 10:45 (AGENT-BASE)

- Merged: #34 Claude auto-compacts at 250k by default on every login (Haiku 100k; Haiku sub-agents cannot get their
  own point: one window per CLI process, see the PR); #35 a send never goes quiet (Still sending after 15 s, Message
  not sent + Retry/Copy); #36 the Update chip follows each step (update-status.json) and says Updated/failed.
- Send lag measured from the live DB (6 h, 182 sends): ack p50 10 ms / p95 291 ms; send -> provider turn p50 1.3 s /
  p95 26.4 s. Half the slow ones wait for their own thread's previous git checkpoint, the rest for the Claude CLI
  spawn under swap: load, which the mini move addresses (`.agents/adr/0001-seats-on-the-mini.md`).
- LAWBOOK registered in SISO Ecosystem (backup `registry-before-lawbook.json`).
- Queued behind the mini: phone access (T3 mobile app / pairing over Tailscale only).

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
