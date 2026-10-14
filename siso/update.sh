#!/bin/zsh
# The sidebar's Update button (apps/server/src/siso/versionRoute.ts): build main in its own worktree, so no one's
# branch in the checkout is touched, then publish and install it (release.sh install). One run at a time.
set -eu
export PATH=/opt/homebrew/opt/node@22/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
lock=~/.local/state/siso-code/update.lock
mkdir "$lock" 2>/dev/null || { echo "$(date) an update is already running"; exit 0; }
trap 'rmdir "$lock"' EXIT
repo=${0:A:h:h}
wt=~/SISO_Workspace/_data/worktrees/siso-code/release
echo "$(date) updating from $repo"
git -C "$repo" fetch -q origin main
[ -d "$wt" ] || git -C "$repo" worktree add -q --detach "$wt" origin/main
git -C "$wt" checkout -q --detach origin/main
"$wt/siso/release.sh" install
