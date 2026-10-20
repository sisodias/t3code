#!/bin/zsh
# Install a laptop build of SISO Code (the newest GitHub release laptop-<sha>, or the tag given) into
# ~/.local/share/siso-code/app/t3 and restart launchd com.siso.code. The copy it replaces goes to the Trash; any older
# build comes back with `install-laptop.sh laptop-<sha>`. SISO_CODE_APP and SISO_CODE_RESTART point it elsewhere (a
# headless test server); unset, it is the laptop app.
# A restart cancels every running turn and resumes each thread, so a launchd restart waits up to 10 min
# (SISO_INSTALL_WAIT seconds) for no run to be active and refuses within 2 h of the last install; --force-now skips
# both (the Update chip passes it: a person clicked). --dry-run reports the decision and installs nothing.
set -eu
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
force=0 dry=0 tagArg=""
for a in "$@"; do
  case $a in
    --force-now) force=1 ;;
    --dry-run) dry=1 ;;
    *) tagArg=$a ;;
  esac
done
set -- ${tagArg:+"$tagArg"}
# Only laptop-<sha> releases are builds; anything else on the repo (evidence, notes) is never picked.
TAG=${1:-$(gh release list -R sisodias/siso-code -L 20 --json tagName -q '[.[] | select(.tagName | startswith("laptop-"))][0].tagName')}
APP=${SISO_CODE_APP:-$HOME/.local/share/siso-code/app}
STATE=${SISO_CODE_STATE:-$HOME/.local/state/siso-code}
verify_runtime() {
  node --input-type=module - "$STATE/runtime-version.json" "$TAG" "${SISO_CODE_HEALTH_URL:-http://127.0.0.1:5490/}" <<'JS'
import fs from 'node:fs';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
try {
  const [file, expected, address] = process.argv.slice(2);
  const identity = JSON.parse(fs.readFileSync(file, 'utf8'));
  const url = new URL(address);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const localAddresses = Object.values(os.networkInterfaces()).flat().map(entry => entry?.address);
  if (!['127.0.0.1', 'localhost', '::1', ...localAddresses].includes(hostname)) process.exit(1);
  if (identity.tag !== expected || !Number.isInteger(identity.pid) || identity.pid <= 0) process.exit(1);
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  const listeners = execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'], {encoding:'utf8'}).trim().split(/\s+/);
  if (!listeners.includes(String(identity.pid))) process.exit(1);
  const response = await fetch(url, {signal:AbortSignal.timeout(2000), redirect:'error'});
  if (response.status !== 200) process.exit(1);
} catch { process.exit(1); }
JS
}
[ "$(cat $APP/t3/TAG 2>/dev/null)" = "$TAG" ] && verify_runtime && { echo "already running $TAG"; exit 0; }
if [ -z "${SISO_CODE_RESTART:-}" ] && [ $force = 0 ]; then
  db=$HOME/.local/state/siso-code/userdata/statev2.sqlite
  active() {
    sqlite3 "file:$db?mode=ro" "SELECT count(*) FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
      WHERE r.status IN ('preparing', 'starting', 'running', 'waiting')
        AND t.archived_at IS NULL AND t.deleted_at IS NULL"
  }
  last=$(stat -f %m $APP/t3/TAG 2>/dev/null || echo 0)
  ago=$(( $(date +%s) - last ))
  if [ $ago -lt 7200 ]; then
    echo "refused: last install was $((ago / 60)) min ago; installs are at most every 2 h (--force-now to override)"
    exit 3
  fi
  waited=0 limit=${SISO_INSTALL_WAIT:-600}
  [ $dry = 1 ] && limit=0
  while n=$(active); [ "$n" -gt 0 ]; do
    if [ $waited -ge $limit ]; then
      echo "refused: $n run(s) still active after ${waited}s; a restart would cut them (--force-now to override)"
      exit 3
    fi
    [ $waited = 0 ] && echo "waiting for $n active run(s) to finish (up to ${limit}s)"
    sleep 15
    waited=$((waited + 15))
  done
fi
[ $dry = 1 ] && { echo "dry run: would install $TAG now"; exit 0; }
tmp=$(mktemp -d)
gh release download "$TAG" -R sisodias/siso-code -p '*.tar.gz' -D "$tmp"
tar -xzf "$tmp"/*.tar.gz -C "$tmp"
echo "$TAG" >"$tmp/t3/TAG"
[ -d $APP/t3 ] && mv $APP/t3 "$tmp/t3-was-$(cat $APP/t3/TAG 2>/dev/null || echo old)" && trash "$tmp"/t3-was-*
mv "$tmp/t3" $APP/t3
eval "${SISO_CODE_RESTART:-launchctl kickstart -k gui/$(id -u)/com.siso.code}"
for attempt in {1..60}; do
  if verify_runtime; then
    echo "installed and verified running $TAG"
    exit 0
  fi
  sleep 2
done
echo "failed: $TAG was staged but the expected running build did not become ready"
exit 1
