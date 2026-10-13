#!/bin/zsh
# Nightly: bring T3 Code's main into ours, build, restart. Never leaves main half merged; a failure keeps the running build.
set -u
cd "${0:A:h}/.." || exit 1
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
LOG=~/.local/state/siso-code/sync.log; INBOX=~/SISO_Workspace/SISO_Agents/agent-zero/siso-agent-zero/.agents/a0/inbox.log
say() { echo "$(date '+%F %H:%M') $*" | tee -a "$LOG"; }
# T3 runs on the laptop: after each build, publish a production copy (server, its node_modules, the web files as
# dist/client) as a GitHub release laptop-<sha>; Agent Base's update (tools/siso-code-install) installs the newest one.
publish() {
  local out tag; out=$(mktemp -d) || return 1; tag=laptop-$(git rev-parse --short=8 HEAD)
  { pnpm --filter t3 deploy --prod --legacy "$out/t3" && rsync -a --exclude '*.map' apps/web/dist/ "$out/t3/dist/client/" \
    && find "$out/t3/dist" -name '*.map' -delete && tar -czf "$out/siso-code-$tag.tar.gz" -C "$out" t3 \
    && gh release create "$tag" "$out/siso-code-$tag.tar.gz" -R sisodias/siso-code --target main \
      --title "SISO Code for the laptop ($tag)" --notes "Production build of main; installed by Agent Base's update."
  } >>"$LOG" 2>&1 && say "published $tag" || tell "could not publish the laptop build"
}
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
  publish
  say "merged $NEW T3 commits, now $(git rev-parse --short HEAD)"
else
  git reset -q --hard "$BEFORE"; tell "build failed after merging $NEW T3 commits; rolled back to ${BEFORE:0:8}"
  (cd apps/web && ../../node_modules/.bin/vp build) >>"$LOG" 2>&1; (cd apps/server && ../../node_modules/.bin/vp pack) >>"$LOG" 2>&1
  exit 1
fi
