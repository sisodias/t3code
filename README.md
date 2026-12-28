# SISO's T3 Code: patches on upstream nightlies

Shaan, 24 Nov 2026: "Remember we have a way of SISO forking it so we can still keep the changes in the future. How can we make sure we're keeping T3's upgrades though?"

The T3 Code that SISO runs is an upstream nightly from pingdotgg/t3code plus a short stack of SISO patches. Each patch is a branch on this fork, sisodias/t3code. This branch, `siso/tools`, holds the stack's definition and the command that rebuilds it. It shares no history with upstream.

| Patch | Branch | Base | Upstream |
| --- | --- | --- | --- |
| updates: T3's update offer starts a SISO rebuild | `siso/updates` | nightly | SISO-only, never upstream |
| glibc-ceiling: a build made on this laptop may use its own glibc | `siso/linux-glibc-ceiling` | nightly | draft in `upstream-pr/linux-glibc-ceiling.md` |
| safeguard-fallback: a turn Claude's safeguards refuse is sent again once on `safeguardFallbackModelSelection` | `siso/safeguard-fallback` | nightly | SISO-only for now |
| limit-fallback: a turn that hits its seat's usage limit, in any thread or delegated child, is sent again once on `limitFallbackModelSelection` ([fork PR](https://github.com/sisodias/t3code/pull/13)) | `siso/limit-fallback` | safeguard-fallback | SISO-only for now |
| failed-wake-redeliver: a delegated child's wake that fails mid-run is sent to the parent again once, reconcile-first if the failed run did work ([fork PR](https://github.com/sisodias/t3code/pull/21)) | `siso/failed-wake-redeliver` | limit-fallback | SISO-only for now |
| idle-compaction-codex-120k: compaction floor 120K, and Codex threads join idle and stale-return compaction ([fork PR](https://github.com/sisodias/t3code/pull/23)) | `siso/idle-compaction-codex-120k` | limit-fallback | SISO-only for now |
| spawn-quota-check: an agent is not started on a plan whose quota is spent | `siso/spawn-quota-check` | nightly | SISO-only |
| thread-move: agents move a thread to another project with `t3_thread_move` | `siso/thread-move` | nightly | SISO-only for now |
| rooms: agent-first Glass-Wall Rooms (`t3_room_manage`, passive live `@lead` shadow on native turns, minimal native `Turn into room` / `Room` header menu opening native `SideThreadPane` tabs) ([fork PR](https://github.com/sisodias/t3code/pull/25)) | `siso/rooms-mvp` | nightly | pitched on [Discussion #28959](https://github.com/pingdotgg/t3code/discussions/28959#discussioncomment-20371821) |
| codex-archived-sessions: scan Codex `archived_sessions/` alongside `sessions/` so rollouts archived between scans stay in T3 Usage and `token-lifetime` ([fork PR](https://github.com/sisodias/t3code/pull/28)) | `siso/codex-archived-sessions` | nightly | SISO-only for now |
| agent-steer: an agent's message joins the running turn instead of queuing | `siso/agent-steer` | nightly | SISO-only for now |
| browser-origin: another site's page cannot sign a browser in to T3 or replace its session | `siso/browser-origin` | nightly | Security. SISO-only for now |
| fresh-context-opens: a message sent with `freshContext` arrives whole, not as a pointer to it | `siso/fresh-context-opens` | nightly | SISO-only for now |
| child-no-cards: a delegated agent that asks a question or for a secret is refused, instead of waiting on a card nobody sees | `siso/child-no-cards` | nightly | SISO-only for now |
| codex-probe-no-plugin-clone: T3's checks on Codex stop downloading its plugin list | `siso/codex-probe-no-plugin-clone` | nightly | SISO-only for now |
| settled-thread-archive: a thread settled or archived for 30 days moves its steps to a checked file on the vault and gets them back when opened. `userdata/thread-archive.json` sets `target` (a folder, or `ssh://user@host/folder`), `days` and `enabled`; without it, only a machine that has `/Volumes/SISO-STORAGE-VAULT/archives/t3-threads` archives | `siso/settled-thread-retention` | nightly | SISO-only |
| stalled-start keeps a stuck chat from blocking the next chat on the same plan | `siso/stalled-start` | nightly | SISO-only for now |

The rule since 13 Dec 2026: a patch stays only if it is part of the fork machinery (updates, glibc-ceiling), keeps agents running (fallbacks, quota check, thread-move) or closes a security hole, and upstream has nothing like it. UI changes go upstream or not at all.

Dropped patches. Their branches stay on the fork; to bring one back, add its entry to `stack.json` again:

| Patch | Branch | Dropped | Why |
| --- | --- | --- | --- |
| one-list: the sidebar lists linked machines' open chats | `siso/one-list` | 9 Dec 2026, v0.1.16-nightly.20261209.5954 | Upstream covers it. Since #49797 every machine on the T3 Connect account connects automatically, and the sidebar lists every connected machine's threads on web, desktop and mobile (`docs/user/thread-sidebar.md`). #51000 also groups related threads across machines. A machine on another account appears once it is added under Settings → Environments. The Fleet button still lists peer-linked machines' agents. |
| folder-thread-groups: render thread groups inside boring-sidebar project folders | `siso/folder-thread-groups` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Stock T3's normal sidebar (Boring sidebar off) gives collapsible cross-project/cross-machine Thread Groups with full drag-and-drop and the Working section; Boring sidebar disabled drag-and-drop and added project-folder clutter. |
| machine-folder: collect a machine's threads in a pinned server folder + header Move thread | `siso/machine-folder` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Replaced by stock T3 cross-machine Thread Groups (SISO, HALO, Eric, Personal) with Boring sidebar off, and stock T3 thread handoff. |
| no-queue: messages join the running turn | `siso/no-queue` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Replaced by `agent-steer` on 22 Dec 2026. It was dropped because upstream has a **Steer** follow-up setting, but that covers only messages typed in the app. Agents' messages queued again, for up to three hours on 22 Dec. |
| video-backgrounds (+ background-page) | `feat/theme-video-backgrounds` (#1) | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Shaan, 13 Dec: "minimal stuff on top of T3 so we actually get all of its benefits". Cosmetic, 1.4k lines across 18 files. |
| usage-billing-dates | `siso/usage-billing-dates-v2` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Same trim. Cosmetic, and it stopped the 13 Dec build by conflicting with the other patches in `apps/server/src/cli/thread.ts`. |
| compact-composer-mic | `siso/compact-composer-mic` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Same trim. UI only. |
| agent-info | `siso/agent-info-v2` | 13 Dec 2026, v0.1.17-nightly.20261212.6133 | Same trim. UI card; no agent instructions depend on it. |
| fleet, fleet-doing | `siso/fleet`, `siso/fleet-doing` | before 13 Dec 2026 | Not in `stack.json`; upstream's sidebar lists every connected machine's threads. |

`stack.json` gives the order, each patch's tests, and the checks run on the combined build.

### Automatic thread groups

The optional Linux user service files new, ungrouped threads in selected projects into your configured T3 thread groups (such as `SISO`, `HALO`, `Eric`, and `Personal`). Within SISO workspaces, a title mentioning HALO files to `HALO`. T3 keeps control of existing groups, delegated children, forks, workflows and manual moves.

The service reads new rows from the local T3 projection every five seconds. It waits eight seconds for a title, or up to 75 seconds for a placeholder. Only the T3 CLI client writes group membership. The checkpoint stores a row number and pending IDs, plus the group keys for settled threads when flat history is enabled. No model calls or T3 restart are needed.

Install the two scripts from `bin/t3-auto-groups` and `bin/t3-group-client.mjs` together in `~/.local/lib/siso-t3-auto-groups/`. Install the service from `systemd/` in `~/.config/systemd/user/`. Use a private `~/.config/siso/t3-auto-groups.json` with these fields.

| Field | Value |
| --- | --- |
| `node` | Absolute path to the Node version pinned by the installed T3 source |
| `server` | Absolute path to its `apps/server` with dependencies installed |
| `database` | Absolute path to that instance’s `userdata/statev2.sqlite` |
| `start` | Earliest eligible creation time in UTC ISO format with milliseconds and a trailing Z |
| `projects` | Object mapping each allowed T3 project ID to its default group key |
| `groups` | Map each group key (e.g. `siso`, `halo`, `eric`, `personal`) to the T3 group’s `id` and `name` |
| `sidebarOrder` | Optional list of every group key in pin order, such as `["siso", "halo", "eric", "personal"]` |

With `sidebarOrder`, the service keeps one flat Settled list for those groups. It records each thread’s group before removing the membership, leaving the settlement time unchanged. A reopened thread returns to its previous group unless it already has a new one. Keep the local checkpoint between updates. Removing the option stops future repairs and leaves already flattened threads ungrouped.

When a visible group loses its last pin, the service pins an active member and returns the preceding groups to the top in order. An empty group stays out of the sidebar. A manual reorder with all groups pinned stays in effect until the next pin repair. This option also restores a missing group pin after a manual unpin. To opt out of pin repairs and flattening, omit `sidebarOrder` and restart the user service.

Enable Thread groups in T3 Labs. Run `systemctl --user daemon-reload`, then `systemctl --user enable --now siso-t3-auto-groups.service`. Use `systemctl --user disable --now siso-t3-auto-groups.service` to stop automatic filing. This leaves group memberships intact. Retain the checkpoint when updating so a manual ungroup stays in effect.

## The update command

`bin/t3-siso-update run` (installed as `~/.local/bin/t3-siso-update`):

1. Fetches upstream's nightly tags and takes the newest one.
2. Drops any patch whose upstream PR is merged into that nightly. Rebases every other patch onto the nightly, or onto the patch it stacks on. A patch whose commits are all upstream already rebases to nothing and is dropped.
3. If a patch no longer applies, stops. The current build stays, and the message names the patch, the commit and the conflicting files.
4. Merges the patches onto the nightly. That merge is the build commit, and it is reproducible: the same nightly and patch tips always give the same commit.
5. Runs each patch's tests and the build checks there. Any failure names the patch and keeps the current build.
6. Builds the arm64 AppImage into `~/.local/share/t3code/siso-<version>-<commit>/`, with `build.json` beside it. The app's update feed points at upstream, so T3 keeps offering new nightlies. The build's glibc ceiling is this machine's glibc (`getconf GNU_LIBC_VERSION`), because node-pty compiles against it.
7. Pushes the rebased patch branches with `--force-with-lease`, plus `siso/build` and a `siso/<version>-<commit>` tag. Fast-forwards the fork's `main` to the nightly.
8. With `run --switch` (what the automatic trigger uses), arms `bin/t3-switch-when-idle --to <AppImage> --strict`. The switch waits until no turn has run on the laptop for 90 s. It never cuts a turn, and gives up after 6 h. Then it swaps the app hidden, checks it is healthy, and rolls back to the previous build if not. A plain `run` builds only.
9. Cross-builds the same build commit as the Mac mini's `t3` runtime and ships it there with `bin/t3-siso-mini` (see below). A failure there is reported and never fails the laptop build. `--no-mini` skips it.

Logs, `state.json` and `history.log` are in `~/.local/state/t3-siso-update/`. Results and failures go to `notify_thread` in `stack.json`; a run's `--wake THREAD` overrides it.

Measured files, such as `agentContextBudget.json`, merge with `bin/siso-sum-json`: upstream's new value plus each patch's own growth. The build's budget test then checks the sum.

## What starts it: T3 offering an update

**On, with a strict idle gate, since 13 Dec 2026** (Shaan: "make sure our laptop and Mac Mini auto update without breaking any of the agents running"). History: off 4–10 Dec because the old switch restarted T3 mid-session; build-only 10–13 Dec. Now the trigger runs `run --switch`. The laptop restarts onto the new build only after 90 s with no running turn. The mini follows under the same rule. At most one automatic build a day.

Shaan's rule is "Nothing runs on a timer". The `updates` patch hooks T3's own update check, which runs at startup and every 4 hours inside T3; SISO adds no timer.

- When that check finds a newer upstream nightly, T3 runs `t3-siso-update trigger --offered <version>`, which starts `run` as the transient systemd user unit `t3-siso-update`.
- "Download update" in T3 never fetches the stock build. It starts the same rebuild and says so.
- That makes upstream publishing a nightly, as seen by T3's own check, the event. Without this patch, the stock updater would replace the AppImage with an unpatched build.

A run is skipped when the same nightly and patch tips have already been built, or have already failed. `run --force` overrides that.

A repeat run on a build already shipped (built, its tag on the fork at the same commit, the switch already armed for it) ends ok and sends no message.

## The Mac mini: `bin/t3-siso-mini`

The mini runs the headless `t3` runtime under launchd (`com.t3tools.t3code.service`), not the AppImage. Nothing is built there: its memory is busy with agents.

1. `build` (laptop, in the build lane at the build commit): `APP_VERSION=<V> cli.ts build` and `cli.ts build-exe --target darwin-arm64`, then upstream's `build-cli-archive.ts --platform mac`. The resource monitor (Rust, built per target) comes from upstream's own darwin-arm64 archive of the same nightly. `codesign` is a no-op shim here, so the archive is unsigned. V is `<nightly>-siso-<build commit[:10]>`.
2. `ship`: copies the archive, `cli-entitlements.plist` and this script to the mini. It writes the wanted version, which supersedes any older waiting `apply`, and starts `apply` there in the background.
3. `apply` (mini): checks the sha256s, then signs ad hoc the same files upstream's `signMacArchiveContents` signs, and checks `t3 --version`. It repacks the archive with `SHA256SUMS` and waits for **90 s with no run preparing, starting, running or waiting**, giving up after 24 h. It checks disk space for the backup and T3's trial copy, then runs `t3-db-backup run --force` and `verify --quick`. Once the mini is still idle, it runs upstream's own `T3CODE_RELEASE_BASE_URL=http://127.0.0.1:<port> t3 update <V> --yes`. That does T3's database preflight and the boot-service handoff (backup, trial boot, commit, recovery). Last, it checks the service runs V.

`t3-siso-mini status` (from either machine) shows the last result. Logs are in `~/.local/state/t3-siso-mini/`. On restarts, T3's own **Continue threads after a server update** setting (on by default on both machines) resumes any thread a crash or reboot cut. The idle gates mean an update never relies on it.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | built and armed, or nothing to do |
| 10 | a patch no longer applies |
| 11 | patches conflict with each other |
| 12 | a test failed |
| 13 | the build failed |
| 14 | setup or git failed |
| 15 | the switch was not armed |

## Setup on a machine

```sh
git clone --filter=blob:none https://github.com/sisodias/t3code.git && cd t3code
git remote add upstream https://github.com/pingdotgg/t3code.git
git worktree add ../siso-tools siso/tools
git worktree add --detach ../siso-build                                   # the command's own lane; it owns it
ln -s "$PWD/../siso-tools/bin/t3-siso-update" ~/.local/bin/t3-siso-update
```

Edit `lane` in `stack.json` if the build lane lives elsewhere.

On Arch, also `sudo pacman -S libxcrypt-compat`: upstream's AppImage build packages a `.deb` too, with a bundled fpm whose Ruby needs `libcrypt.so.1`. The command checks for it before it starts.

## Adding or removing a patch

- To add one: push its branch to the fork, then add an entry to `stack.json` with `name`, `branch`, `base` (`upstream` or an earlier patch's name) and `tests`.
- `t3-siso-update run --no-switch --no-mini` builds with the new patch and runs every test, without changing the T3 in use. GitHub's machines cannot check it: they have started nothing on this fork since 30 Nov 2026, though Actions are on.
- Once upstream takes a patch, the command drops it on its own. Then delete its entry here.
