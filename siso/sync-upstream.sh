#!/bin/zsh
# Nightly: bring T3 Code's main into ours, build, restart. Never leaves main half merged; a failure keeps the running build.
set -u
cd "${0:A:h}/.." || exit 1
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
LOG=~/.local/state/siso-code/sync.log; INBOX=~/SISO_Workspace/SISO_Agents/agent-zero/siso-agent-zero/.agents/a0/inbox.log
say() { echo "$(date '+%F %H:%M') $*" | tee -a "$LOG"; }
# The laptop serves T3's files itself (siso/laptop-door.mjs); refresh its copy after each build.
laptop() { rsync -a --delete --exclude '*.map' apps/web/dist/ laptop:.local/share/siso-code/web/ >>"$LOG" 2>&1 \
  && scp -q siso/laptop-door.mjs laptop:.local/share/siso-code/laptop-door.mjs >>"$LOG" 2>&1 || tell "could not refresh the laptop's copy"; }
tell() { say "$*"; [ -f "$INBOX" ] && echo "$(date +%H:%M) SISO-CODE sync: $*" >> "$INBOX"; }
[ -z "$(git status --porcelain)" ] || { tell "skipped: uncommitted changes in siso-code"; exit 1; }
git checkout -q main && git fetch -q upstream && git fetch -q origin || { tell "fetch failed"; exit 1; }
BEFORE=$(git rev-parse HEAD); NEW=$(git rev-list --count HEAD..upstream/main)
[ "$NEW" -eq 0 ] && { say "up to date"; exit 0; }
if ! git merge -q --no-edit upstream/main >>"$LOG" 2>&1; then
  git merge --abort; tell "conflict merging $NEW T3 commits; main left at ${BEFORE:0:8}; needs a person"; exit 1
fi
if pnpm install --frozen-lockfile >>"$LOG" 2>&1 && (cd apps/web && ../../node_modules/.bin/vp build) >>"$LOG" 2>&1 && (cd apps/server && ../../node_modules/.bin/vp pack) >>"$LOG" 2>&1; then
  git push -q origin main >>"$LOG" 2>&1
  launchctl kickstart -k gui/$(id -u)/com.siso.code; laptop
  say "merged $NEW T3 commits, now $(git rev-parse --short HEAD); restarted"
else
  git reset -q --hard "$BEFORE"; tell "build failed after merging $NEW T3 commits; rolled back to ${BEFORE:0:8}"
  (cd apps/web && ../../node_modules/.bin/vp build) >>"$LOG" 2>&1; (cd apps/server && ../../node_modules/.bin/vp pack) >>"$LOG" 2>&1; laptop
  exit 1
fi
