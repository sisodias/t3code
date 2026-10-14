# What comes over from Agent Base

Shaan, 14 Oct: "figure out what stuff from our original system we bring in over to T3 code considering this fork is now
our new SISO code that we own" and "see what other UIs we have on our old SISO agent base ... figure out how to move it
into our SISO folder so when we get new merges it doesn't fuck all this up". Agent Base is `siso-internal-labs-agent-base`
(AB below). Its node on 127.0.0.1:5401 stays the data source until a feature is ported; the server reads it and relays it
under `/api/siso/*`, so remote clients work (AB answers loopback only, with one allowed origin). Its web UI is retired:
pages on 5401 redirect here (AB #184); the slot port (5411/5412) still serves the old screens.

Rule: new code lives in `apps/web/src/siso/` and `apps/server/src/siso/`; T3's files get only `// siso:` mount lines, so
`siso/sync-upstream.sh` merges stay clean. New pages are routes under `/siso/*` mounted from one line in T3's router.

## Inventory of the old app (14 Oct, headless, build v216 on slot 5411)

Screenshots: `~/SISO_Workspace/_data/agent-base/shots/old/<name>.png` (not in git). The old UI needs two shims to render
headless: an `Origin: http://127.0.0.1:5401` header, and `pages: []` on the t3 seat rows of `/api/agents`, whose absence
crashes it.

| Screen (shot)                                                                 | What it shows                                                           | Verdict                                        |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| Agent Base space (`agent-base`)                                               | org tree side nav, chat with a seat                                     | merged: org chart and T3 threads (ported)      |
| Usage / Tokens (`tokens`, `stats`)                                            | limit cards per login, today's spend, 30-day trend, hour of day, totals | **keep, B1** (stats tab is the same page)      |
| Servers (`servers`)                                                           | machines probed over ssh: load, memory, disk, services, agents, tokens  | **keep, B3**                                   |
| Tasks (`tasks`)                                                               | Agent Zero's task tree: open roots, needs you, went live                | **keep, B4**                                   |
| Agent Zero's org card (`agent-zero-card`)                                     | goals, timeline, needs, announcements                                   | **keep, B2**                                   |
| Voice (`voice`)                                                               | dictation calendar, history, stats, dictionary, settings                | **keep, B8** (5401 stays its API)              |
| Rolodex (`rolodex`)                                                           | people by level, gaps to fill                                           | **keep, B7**                                   |
| Questions (`questions`)                                                       | empty placeholder for what agents ask                                   | merge into the needs-you bell, B5              |
| Estate, Library (`estate`, `library`)                                         | World / Library / Register; catalogue of docs, built, live, works       | keep later as one Library page (B10)           |
| Communications, Agency (`communications`)                                     | WhatsApp chats and people                                               | stays in Agent Base (private data); not ported |
| Org chart tab (`orgchart`)                                                    | the full org chart                                                      | drop: the sidebar org chart                    |
| Browser (`browser`)                                                           | web tabs beside agents                                                  | drop: T3's Browser panel                       |
| SISO Code, Agents Hub, App Factory (`siso-code`, `agents-hub`, `app-factory`) | a link and two placeholders                                             | drop: hubs get their own sites                 |

## Next, in order

| #   | What                                                                                                                                    | AB source                                                                             | Target                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A   | **Seat page**: the seat's own thread, every thread it spun up (sub-agents by lineage, threads it launched over MCP), the seats under it | `AgentZeroPage.tsx` (team), `SubagentsPopover.tsx`                                    | `siso/SeatPage.tsx` at `/siso/seat/$name`; `server siso/launchedBy.ts`   |
| B1  | **Tokens**: spend per login today/week/month, limits, models                                                                            | `TokensSpace.tsx` (404 lines), `/api/tokens`, `/api/usage`                            | `siso/TokensPage.tsx` at `/siso/tokens`                                  |
| B2  | **Agent Zero dashboard**: goals, timeline, needs, tasks, announcements, servers                                                         | `AgentZeroPage.tsx`, `widgets/*`, `/api/hub/a0`, `/api/announcements`, `/api/servers` | `siso/ZeroPage.tsx` at `/siso/zero`                                      |
| B3  | **Servers**: machine health, agents and tokens per machine                                                                              | `ServersSpace.tsx` (398), `/api/servers`                                              | `siso/ServersPage.tsx` at `/siso/servers`                                |
| B4  | **Tasks**: Agent Zero's list, detail, tell                                                                                              | `TasksPage.tsx` (201), `/api/a0/tasks` (+SSE), `/api/a0/tell`                         | `siso/TasksPage.tsx`; agents reach it by MCP later                       |
| B5  | **Needs-you bell**: a seat waiting on him                                                                                               | `AgentBell.tsx`, `NotificationBell.tsx`                                               | merge into the org chart's needs-you state and T3's own pending-approval |
| B6  | **Group / project dashboard**                                                                                                           | `OrgPage.tsx` (243), `ProjectDashboard.tsx`, `/api/org/project/:id`                   | `siso/GroupPage.tsx`, opened from a group row in the org chart           |
| B7  | **Rolodex**: people and their projects                                                                                                  | `RolodexSpace.tsx`, `/api/rolodex`                                                    | `siso/RolodexPage.tsx`                                                   |
| B8  | **Voice page**: dictation history, stats, dictionary                                                                                    | `VoiceSpace.tsx`, `@siso/voice`, `/api/voice/*`                                       | `siso/VoicePage.tsx` (the composer mic is already here)                  |
| B9  | Retire AB's app: its launcher and icon open SISO Code; archive, do not delete                                                           | `apps/desktop` (SISO OS.app)                                                          | AB repo `_archive/`; icon swap                                           |

Each page gets a link in the sidebar footer (beside Settings) and a command-palette entry.

### A, the seat page: what T3 records and what we add

- Sub-agents: T3 sets `lineage.parentThreadId` with `relationshipToParent: "subagent"` (and `"fork"` for forks); the
  client shell has `lineage`. T3's right panel already lists them ("Previous agents", `ThreadRelationshipsControl.tsx`),
  for one thread; the seat page lists them for the seat and its folder.
- Threads a seat launched: `t3_thread_launch` and `create_threads` record only `createdBy: "agent"`, `creationSource:
"mcp"`; the caller is on the first message (`senderThreadId`) or a parent timeline record, not on the child. The page
  reads the launch record from the server: `apps/server/src/siso/launchedBy.ts` answers `GET /api/siso/launched?thread=`
  from those existing records (first message `senderThreadId`, `thread.created.record`), so nothing is guessed.
- Seats under it: from the org chart (Agent Zero: ESTATE).
- Opened from the seat's row in the org chart (an icon on hover). Each entry: face/title, live state, last activity, opens.

## Ported

| Feature                                                          | AB source                                | Here                                                        |
| ---------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| Org chart: flat shape, live state, seats as folders, own section | `Sidebar.tsx`, `packages/siso-side-nav`  | `siso/OrgTree.tsx` (#16)                                    |
| Clicking a seat opens its pinned thread                          | AB chat over `/chat/:id/ws`              | `siso/OrgTree.tsx` `useOpenAgent` (#13)                     |
| Composer HUD: context %, 5-hour and weekly limits, mic           | `Hud.tsx`, `/api/voice/transcribe`       | `siso/ComposerHud.tsx` (#12)                                |
| Settable auto-compact point; nothing compacts unless asked       | none in AB                               | `siso/autoCompact.ts` (#12, #14)                            |
| Halo rim on the composer and details card                        | AB's halo-rim                            | `siso/siso.css` (#12)                                       |
| Every plan's 5-hour/weekly usage in the context hover            | `TokensSpace.tsx` LimitBar, `/api/usage` | `siso/PlansCard.tsx`, `server siso/usageRoute.ts` (#18)     |
| Version chip with one-click Update                               | `UpdateToast.tsx`                        | `siso/VersionChip.tsx`, `server siso/versionRoute.ts` (#15) |
| Faces and living icons                                           | `packages/halo-face`                     | `siso/halo-face/` (vendored)                                |

## Already in T3 (keep theirs)

| Feature                                                 | Why T3's wins                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Chat and composer, checkpoints, turn dividers           | T3's turns, diffs, checkpoints and pickers beat AB's `ChatView.tsx`                         |
| Thread list, pins, settled; starred page                | T3's shelves and pins cover AB's `StarredPage.tsx` and agent pins                           |
| Terminal, web tab                                       | T3's terminal drawer and Browser panel replace AB's herdr panes and `Browser.tsx`           |
| Command palette, settings, keybindings, history buttons | AB's `CommandBar.tsx` is never imported                                                     |
| Remote reach (phone, other machines)                    | T3's pairing, tunnel and mobile app                                                         |
| Sub-agents of one thread                                | T3's right panel lists them (`ThreadRelationshipsControl.tsx`); AB's `SubagentsPopover.tsx` |

## Drop

| Feature                                                              | Why                                                                   |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Herdr panes as the chat (`packages/siso-terminal`, `/term/:id/ws`)   | Seats run as SISO Code threads now                                    |
| AB's chat page, move-to menu, recent output                          | T3's thread view; moving a thread between models is T3's model picker |
| AB's org chart tab and tour (`OrgChart.tsx`, `OrgTour.tsx`)          | The sidebar org chart is the one org chart                            |
| Fleet stats (`StatsPage.tsx`), `GroupDashboard.tsx` (never imported) | Folded into Servers and the group page                                |
| Iframe of AB's nav                                                   | Replaced by the native tree (`siso/_archive/OrgNav.tsx`)              |
