#!/bin/zsh
# Install a laptop build of SISO Code (the newest GitHub release laptop-<sha>, or the tag given) into
# ~/.local/share/siso-code/app/t3 and restart launchd com.siso.code. The copy it replaces goes to the Trash; any older
# build comes back with `install-laptop.sh laptop-<sha>`. SISO_CODE_APP and SISO_CODE_RESTART point it elsewhere (a
# headless test server); unset, it is the laptop app.
set -eu
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
# Only laptop-<sha> releases are builds; anything else on the repo (evidence, notes) is never picked.
TAG=${1:-$(gh release list -R sisodias/siso-code -L 20 --json tagName -q '[.[] | select(.tagName | startswith("laptop-"))][0].tagName')}
APP=${SISO_CODE_APP:-$HOME/.local/share/siso-code/app}
[ "$(cat $APP/t3/TAG 2>/dev/null)" = "$TAG" ] && { echo "already on $TAG"; exit 0; }
tmp=$(mktemp -d)
gh release download "$TAG" -R sisodias/siso-code -p '*.tar.gz' -D "$tmp"
tar -xzf "$tmp"/*.tar.gz -C "$tmp"
echo "$TAG" >"$tmp/t3/TAG"
[ -d $APP/t3 ] && mv $APP/t3 "$tmp/t3-was-$(cat $APP/t3/TAG 2>/dev/null || echo old)" && trash "$tmp"/t3-was-*
mv "$tmp/t3" $APP/t3
eval "${SISO_CODE_RESTART:-launchctl kickstart -k gui/$(id -u)/com.siso.code}"
echo "installed $TAG"
