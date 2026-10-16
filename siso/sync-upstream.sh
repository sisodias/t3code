#!/bin/zsh
# Nightly: bring T3 Code's main into ours, build, restart. Never leaves main half merged; a failure keeps the running build.
set -u
cd "${0:A:h}/.." || exit 1
export PATH=${SISO_SYNC_PATH:-/Users/shaansisodia/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin}
LOG=${SISO_SYNC_LOG:-$HOME/.local/state/siso-code/sync.log}; INBOX=${SISO_SYNC_INBOX:-$HOME/SISO_Workspace/SISO_Agents/agent-zero/siso-agent-zero/.agents/a0/inbox.log}
say() { echo "$(date '+%F %H:%M') $*" | tee -a "$LOG"; }
# T3 runs on the laptop: after each build, publish a production copy (server, its node_modules, the web files as
# dist/client) as a GitHub release laptop-<sha>; Agent Base's update (tools/siso-code-install) installs the newest one.
publish() {
  local out tag; out=$(mktemp -d) || return 1; tag=laptop-$(git rev-parse --short=8 HEAD)
  { pnpm --filter t3 deploy --prod --legacy "$out/t3" && rsync -a --exclude '*.map' apps/web/dist/ "$out/t3/dist/client/" \
    && find "$out/t3/dist" -name '*.map' -delete && tar -czf "$out/siso-code-$tag.tar.gz" -C "$out" t3 \
    && gh release create "$tag" "$out/siso-code-$tag.tar.gz" -R sisodias/siso-code --target "$(git rev-parse HEAD)" \
      --title "SISO Code for the laptop ($tag)" --notes "Production build of main; installed by Agent Base's update."
  } >>"$LOG" 2>&1 || { tell "could not publish the laptop build"; return 1; }
  say "published $tag"
}
tell() { say "$*"; [ -f "$INBOX" ] && echo "$(date +%H:%M) SISO-CODE sync: $*" >> "$INBOX"; }
[ -z "$(git status --porcelain)" ] || { tell "skipped: uncommitted changes in siso-code"; exit 1; }
git checkout -q main && git fetch -q upstream && git fetch -q origin && git merge -q --ff-only origin/main || { tell "fetch or fast-forward failed"; exit 1; }
[[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]] || { tell "local main differs from origin/main; preserved without publishing"; exit 1; }
BEFORE=$(git rev-parse HEAD); NEW=$(git rev-list --count HEAD..upstream/main)
if [ "$NEW" -eq 0 ]; then
  tag=laptop-$(git rev-parse --short=8 HEAD)
  if gh release view "$tag" -R sisodias/siso-code >/dev/null 2>&1; then
    say "up to date"
    exit 0
  fi
  siso/release.sh >>"$LOG" 2>&1 || { tell "source is current but its release could not be published"; exit 1; }
  say "published the missing release $tag"
  exit 0
fi
branch=siso/upstream-sync-$(date +%Y%m%d-%H%M%S)
git checkout -q -b "$branch" || { tell "could not create an isolated candidate branch"; exit 1; }
if ! git merge -q --no-edit upstream/main >>"$LOG" 2>&1; then
  git merge --abort; tell "conflict merging $NEW T3 commits; main left at ${BEFORE:0:8}; needs a person"; exit 1
fi
if heavy -- pnpm install --frozen-lockfile >>"$LOG" 2>&1 && heavy -- node_modules/.bin/vp test run --changed "$BEFORE" --passWithNoTests --maxWorkers 2 >>"$LOG" 2>&1 && (cd apps/web && heavy -- ../../node_modules/.bin/vp build) >>"$LOG" 2>&1 && (cd apps/server && heavy -- ../../node_modules/.bin/vp pack) >>"$LOG" 2>&1; then
  built=$(git rev-parse HEAD)
  git push -q -u origin "$branch" >>"$LOG" 2>&1 || { tell "push rejected; no release published; candidate kept on $branch"; exit 1; }
  body="Merge $NEW upstream commits. Affected tests and web/server builds passed locally on $built. Publication requires the merged tree to match this checked candidate. Automated by the SISO Code upstream-sync script."
  gh pr create -R sisodias/siso-code --base main --head "$branch" --title "chore(siso): sync $NEW upstream commits" --body "$body" >>"$LOG" 2>&1 || { tell "could not open the candidate PR; no release published"; exit 1; }
  gh pr merge -R sisodias/siso-code --merge --admin --match-head-commit "$built" "$branch" >>"$LOG" 2>&1 || { tell "candidate PR did not merge; no release published"; exit 1; }
  git fetch -q origin main || { tell "merged but cannot verify origin/main; no release published"; exit 1; }
  [[ "$(git rev-parse HEAD^{tree})" = "$(git rev-parse origin/main^{tree})" ]] || { tell "main changed beyond the checked tree; no release published"; exit 1; }
  git checkout -q --detach origin/main || { tell "could not select the verified merge; no release published"; exit 1; }
  publish || exit 1
  say "merged $NEW T3 commits, now $(git rev-parse --short HEAD)"
else
  tell "build failed after merging $NEW T3 commits; candidate retained on $branch; running build unchanged"
  exit 1
fi
