# SISO's T3 Code: patches on upstream nightlies

Shaan, 24 Nov 2026: "Remember we have a way of SISO forking it so we can still keep the changes in the future. How can we make sure we're keeping T3's upgrades though?"

The T3 Code that SISO runs is an upstream nightly from pingdotgg/t3code plus a short stack of SISO patches. Each patch is a branch on this fork, sisodias/t3code. This branch, `siso/tools`, holds the stack's definition and the command that rebuilds it. It shares no history with upstream.

| Patch | Branch | Base | Upstream |
| --- | --- | --- | --- |
| no-queue: messages join the running turn | `siso/no-queue` | nightly | draft in `upstream-pr/no-queue.md` |
| updates: T3's update offer starts a SISO rebuild | `siso/updates` | nightly | SISO-only, never upstream |
| glibc-ceiling: a build made on this laptop may use its own glibc | `siso/linux-glibc-ceiling` | nightly | draft in `upstream-pr/linux-glibc-ceiling.md` |
| video-backgrounds | `feat/theme-video-backgrounds` (#1) | nightly | draft is the body of #1 |
| background-page | `feat/theme-background-page` (#2) | video-backgrounds | draft is the body of #2 |
| fleet: a Fleet button lists every machine's agents | `siso/fleet` (#6) | nightly | draft is the body of #6 |
| fleet-doing: fleet rows say what each agent is doing | `siso/fleet-doing` (#7) | fleet | draft is the body of #7 |
| Subscription billing dates in Usage | `siso/usage-billing-dates` | nightly | [upstream idea](https://github.com/pingdotgg/t3code/discussions/43760), [fork PR](https://github.com/sisodias/t3code/pull/8) |
| safeguard-fallback: a turn Claude's safeguards refuse is sent again once on `safeguardFallbackModelSelection` | `siso/safeguard-fallback` | nightly | SISO-only for now |
| limit-fallback: a turn that hits its seat's usage limit, in any thread or delegated child, is sent again once on `limitFallbackModelSelection` ([fork PR](https://github.com/sisodias/t3code/pull/13)) | `siso/limit-fallback` | safeguard-fallback | SISO-only for now |
| agent-info: an Info button shows the card each agent writes about itself ([fork PR](https://github.com/sisodias/t3code/pull/15)) | `siso/agent-info` | nightly | SISO-only for now |
| compact-composer-mic: dictation starts from the collapsed phone composer | `siso/compact-composer-mic` | nightly | SISO-only for now |
| spawn-quota-check: an agent is not started on a plan whose quota is spent | `siso/spawn-quota-check` | nightly | SISO-only |
| thread-move: agents move a thread to another project with `t3_thread_move` | `siso/thread-move` | nightly | SISO-only for now |
| machine-folder groups open threads by host and adds Move thread to the header | `siso/machine-folder` | folder-thread-groups | SISO only |

### Work on another machine

In **Settings → Labs**, turn on **Boring sidebar (group by project)**. Pin one project on the destination and choose the **Server** icon. Use a project whose checkouts belong to one machine. Under **All projects**, that folder collects its machine’s open threads. Live children and running pinned threads also have shortcuts there. The **+** starts a draft in the marked project. Changing the icon or unpinning restores normal folders. Each thread keeps its own project and files.

Choose **Move thread** in the header, pick a linked machine and confirm when the current turn and its agents have finished. An agent can propose its own move with `t3_thread_handoff`. For a return trip, link the machines in both directions. Use a Git checkout with a commit on each host. Choose the corresponding project if T3 asks. General workspace folders outside Git can first use **Move to project…** while idle. That step changes where future turns run and leaves existing files behind.

T3 carries recent conversation text and eligible Git changes into the continuation. **Open original** on the move divider opens the previous machine’s read-only history. For several moves, follow each divider back. Keep every source environment and its T3 data available, including a persistent T3 home on any container. Ignored files, local provider logins and running processes stay on the original host.

Dropped patches. Their branches stay on the fork for reference:

| Patch | Branch | Dropped | Why |
| --- | --- | --- | --- |
| one-list: the sidebar lists linked machines' open chats | `siso/one-list` | 9 Dec 2026, v0.1.16-nightly.20261209.5954 | Upstream covers it. Since #49797 every machine on the T3 Connect account connects automatically, and the sidebar lists every connected machine's threads on web, desktop and mobile (`docs/user/thread-sidebar.md`). #51000 also groups related threads across machines. A machine on another account appears once it is added under Settings → Environments. The Fleet button still lists peer-linked machines' agents. |

`stack.json` gives the order, each patch's tests, and the checks run on the combined build.

### Automatic thread groups

The optional Linux user service files new, ungrouped threads in selected projects. HALO projects share one group. Within the selected SISO projects, a title mentioning HALO, Agent Kit, SISO Agency or Bedrock can refine the project default. T3 keeps control of existing groups, delegated children, forks, workflows and manual moves.

The service reads new rows from the local T3 projection every five seconds. It waits eight seconds for a title, or up to 75 seconds for a placeholder. Only the T3 CLI client writes group membership. The checkpoint stores a row number and pending IDs, plus the group keys for settled threads when flat history is enabled. No model calls or T3 restart are needed.

Install the two scripts from `bin/t3-auto-groups` and `bin/t3-group-client.mjs` together in `~/.local/lib/siso-t3-auto-groups/`. Install the service from `systemd/` in `~/.config/systemd/user/`. Use a private `~/.config/siso/t3-auto-groups.json` with these fields.

| Field | Value |
| --- | --- |
| `node` | Absolute path to the Node version pinned by the installed T3 source |
| `server` | Absolute path to its `apps/server` with dependencies installed |
| `database` | Absolute path to that instance’s `userdata/statev2.sqlite` |
| `start` | Earliest eligible creation time in UTC ISO format with milliseconds and a trailing Z |
| `projects` | Object mapping each allowed T3 project ID to its default group key |
| `groups` | Map each of `general`, `bedrock`, `kit` and `halo` to the existing T3 group’s `id` and `name` |
| `sidebarOrder` | Optional list of all four group keys in pin order, such as `["general", "bedrock", "kit", "halo"]` |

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
8. Stops there by default: the new AppImage waits for Shaan's next restart. Only `run --switch` arms `bin/t3-switch-when-idle --to <AppImage>`, which waits until T3 has no turn running, swaps the app, checks it is healthy, and rolls back to the previous build if not.

Logs, `state.json` and `history.log` are in `~/.local/state/t3-siso-update/`. Results and failures go to `notify_thread` in `stack.json`; a run's `--wake THREAD` overrides it.

Measured files, such as `agentContextBudget.json`, merge with `bin/siso-sum-json`: upstream's new value plus each patch's own growth. The build's budget test then checks the sum.

## What starts it: T3 offering an update

**Off since 4 Dec 2026.** `t3-siso-update trigger` prints that automatic updates are off and builds nothing (Shaan: stop restarting T3). Build by hand with `t3-siso-update run`. To turn it back on, remove the early `return` in `cmd_trigger`. What follows is how it works when it is on.

Shaan's rule is "Nothing runs on a timer". The `updates` patch hooks T3's own update check, which runs at startup and every 4 hours inside T3; SISO adds no timer.

- When that check finds a newer upstream nightly, T3 runs `t3-siso-update trigger --offered <version>`, which starts `run` as the transient systemd user unit `t3-siso-update`.
- "Download update" in T3 never fetches the stock build. It starts the same rebuild and says so.
- That makes upstream publishing a nightly, as seen by T3's own check, the event. Without this patch, the stock updater would replace the AppImage with an unpatched build.

A run is skipped when the same nightly and patch tips have already been built, or have already failed. `run --force` overrides that.

A repeat run on a build already shipped (built, its tag on the fork at the same commit, the switch already armed for it) ends ok and sends no message.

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
- Once upstream takes a patch, the command drops it on its own. Then delete its entry here.
