#!/bin/zsh
# The sidebar's Update button (apps/server/src/siso/versionRoute.ts): build main in its own worktree, so no one's
# branch in the checkout is touched, then publish it (release.sh) and install it (install-laptop.sh). One run at a time.
# Each step lands in update-status.json, which the chip reads: running/<phase>, then done or failed with the reason.
set -eu
export PATH=/opt/homebrew/opt/node@22/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
state=${SISO_CODE_STATE:-$HOME/.local/state/siso-code}
lock=$state/update.lock
statusFile=$state/update-status.json
# A run killed mid-way leaves its lock behind; a lock whose pid is gone is taken over, not obeyed forever.
if ! mkdir "$lock" 2>/dev/null; then
  if kill -0 "$(cat "$lock/pid" 2>/dev/null || echo none)" 2>/dev/null; then
    echo "$(date) an update is already running"
    exit 0
  fi
  echo "$(date) taking over a stale update lock"
fi
echo $$ >"$lock/pid"
from=$(cat "${SISO_CODE_APP:-$HOME/.local/share/siso-code/app}/t3/TAG" 2>/dev/null || echo none)
to=""
phase=starting
started=$(date +%s)
say() {
  node -e 'const [f, state, phase, from, to, startedAt, detail] = process.argv.slice(1);
    require("fs").writeFileSync(f + ".tmp", JSON.stringify({ state, phase, from, to: to || null,
      startedAt: Number(startedAt) * 1000, at: Date.now(), detail: detail || null }));
    require("fs").renameSync(f + ".tmp", f);' "$statusFile" "$1" "$phase" "$from" "$to" "$started" "${2:-}"
}
finish() {
  code=$?
  [ $code -ne 0 ] && say failed "$(grep -v '^Progress' $state/update.log | tail -n 2 | tr '\n' ' ' | cut -c1-300)"
  rm -f "$lock/pid"
  rmdir "$lock" 2>/dev/null || true
}
trap finish EXIT
repo=${0:A:h:h}
wt=~/SISO_Workspace/_data/worktrees/siso-code/release
echo "$(date) updating from $repo (installed $from)"
phase=fetching && say running
git -C "$repo" fetch -q origin main
[ -d "$wt" ] || git -C "$repo" worktree add -q --detach "$wt" origin/main
git -C "$wt" checkout -q --detach origin/main
to=laptop-$(git -C "$wt" rev-parse --short=8 HEAD)
if [ "$to" = "$from" ]; then
  phase=done && say done "already on $to"
  exit 0
fi
phase=building && say running
"$wt/siso/release.sh"
phase=installing && say running
# install-laptop.sh restarts com.siso.code; this script runs in its own session, so it outlives that restart.
# A person clicked Update, so it installs now even with runs active.
"$wt/siso/install-laptop.sh" --force-now "$to"
phase=done && say done "installed $to"
echo "$(date) installed $to"
