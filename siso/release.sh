#!/bin/zsh
# Build main as it stands and publish the laptop copy (server, its node_modules, the web files as dist/client) as a
# GitHub release laptop-<sha>; `release.sh install [--force-now|--dry-run]` then installs it here (siso/install-laptop.sh).
set -eu
cd "${0:A:h}/.."
export PATH=/opt/homebrew/opt/node@22/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "check out origin/main first"; exit 1; }
tag=laptop-$(git rev-parse --short=8 HEAD)
if ! gh release view "$tag" -R sisodias/siso-code >/dev/null 2>&1; then
  pnpm install --frozen-lockfile
  (cd apps/web && ../../node_modules/.bin/vp build) && (cd apps/server && ../../node_modules/.bin/vp pack)
  out=$(mktemp -d)
  pnpm --filter t3 deploy --prod --legacy "$out/t3"
  rsync -a --exclude '*.map' apps/web/dist/ "$out/t3/dist/client/"
  find "$out/t3/dist" -name '*.map' -delete
  tar -czf "$out/siso-code-$tag.tar.gz" -C "$out" t3
  gh release create "$tag" "$out/siso-code-$tag.tar.gz" -R sisodias/siso-code --target "$(git rev-parse HEAD)" \
    --title "SISO Code for the laptop ($tag)" --notes "Production build of main; installed by siso/install-laptop.sh."
  trash "$out"
fi
[ "${1:-}" = install ] && shift && exec "${0:A:h}/install-laptop.sh" "$@" "$tag"
echo "published $tag"
