# What comes over from Agent Base

Shaan, 14 Oct: "figure out what stuff from our original system we bring in over to T3 code considering this fork is now
our new SISO code that we own". Agent Base is `siso-internal-labs-agent-base` (AB below); its node on 127.0.0.1:5401
stays the data source. Each row is **in T3** (T3 already does it, keep theirs), **ported**, **building** (a branch is
on it), **to port**, or **drop**. Targets are new files under `apps/web/src/siso/` (web) or `apps/server/src/siso/`.

## To port, by how often Shaan uses it

| #   | Feature                                                                      | Why                                                                                                       | AB source                                                                       | Target                                         |
| --- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1   | Org tree: the registry's shape (Agent Zero, HALO, SISO Agency, Library shut) | He opens every seat from it, all day                                                                      | `apps/web/src/components/Sidebar.tsx`                                           | `siso/OrgTree.tsx` (siso/org-library)          |
| 2   | Composer HUD: context %, 5-hour and weekly limits                            | He watches limits before every big ask                                                                    | `apps/web/src/components/Hud.tsx`, `/api/agents` row `hud`                      | building: siso/nav-orb-context                 |
| 3   | Auto-compact point you can set                                               | He asked for it 13 Oct; AB has no control, only the host's 30% default (`services/host/src/host.ts:1134`) | none in the web                                                                 | building: siso/nav-orb-context                 |
| 4   | Voice button (talk, hear back)                                               | His main way to give long asks                                                                            | `components/VoiceSpace.tsx`, `/api/voice/transcribe`, `/api/voice/speak` (Groq) | building: siso/nav-orb-context                 |
| 5   | Lit orb border on the composer and right-hand card                           | "the highlighted beam around the edge"                                                                    | AB's beam styles                                                                | building: siso/nav-orb-context                 |
| 6   | Spend and accounts popover (each plan's 5h/week, today's spend)              | Which login to use next                                                                                   | `SpendPanel.tsx`, `SpendChip.tsx`, `/api/spend`, `/api/tokens`                  | `siso/AccountsPopover.tsx`                     |
| 7   | Needs-you bell (a seat waiting on him)                                       | Where his attention goes next                                                                             | `AgentBell.tsx`, `NotificationBell.tsx`, `/api/agents/:id/notifications`        | `siso/NeedsBell.tsx`                           |
| 8   | A seat's pages (console cards it posted)                                     | His report URLs live there                                                                                | `/api/agents` row `pages`                                                       | `siso/SeatPages.tsx` in the right panel        |
| 9   | Tasks (Agent Zero's task list, tell)                                         | Hand work to Agent Zero from the app                                                                      | `TasksPage.tsx`, `/api/a0/tasks`, `/api/a0/tell`                                | `siso/Tasks.tsx`; agents reach it by MCP later |
| 10  | Right panel: announcements, recent output                                    | Once a day at most                                                                                        | `App.tsx:863-941`, `/api/announcements`                                         | `siso/RightPanel.tsx`, after 8 and 9           |

## Ported

| Feature                                          | AB source                               | Here                                               |
| ------------------------------------------------ | --------------------------------------- | -------------------------------------------------- |
| Org tree with faces, logos and lines             | `Sidebar.tsx`, `packages/siso-side-nav` | `siso/OrgTree.tsx`                                 |
| Faces and living icons                           | `packages/halo-face`                    | `siso/halo-face/` (vendored)                       |
| Opening a seat opens its own Claude conversation | AB chat over `/chat/:id/ws`             | `siso/OrgTree.tsx` `useOpenAgent`                  |
| SISO name and mark                               | AB brand                                | `branding.ts`, `SidebarChrome.tsx` (`SISO:` lines) |

## Already in T3 (keep theirs)

| Feature                                 | Why T3's wins                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| Chat and composer                       | T3's turns, diffs, checkpoints and model/effort pickers are better than AB's `ChatView.tsx`  |
| Thread list, pinned and settled shelves | T3's shelves; AB's pins (`services/node/src/agent-pins.ts`, unused since 30 Sep) add nothing |
| Terminal                                | T3's terminal drawer replaces AB's herdr panes for the threads it runs                       |
| Command palette, settings, keybindings  | AB has none (its `CommandBar.tsx` is never imported)                                         |
| Remote reach (phone, other machines)    | T3's pairing, tunnel and mobile app                                                          |

## Drop

| Feature                                                                     | Why                                                                           |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Herdr terminal panes as the chat (`packages/siso-terminal`, `/term/:id/ws`) | A seat handed to SISO Code runs here; herdr stays only until nothing calls it |
| AB's own chat page (`ChatView.tsx`)                                         | T3's thread view replaces it                                                  |
| Iframe of AB's nav                                                          | Replaced by the native tree (`siso/_archive/OrgNav.tsx`)                      |
