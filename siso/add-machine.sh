#!/bin/zsh
# [MACHINE_SSH=alias] add-machine.sh NAME URL PRIMARY_SSH [LABEL]: run on the machine being added, or anywhere that can
# `ssh MACHINE_SSH` to it and `ssh PRIMARY_SSH` (the mini adds the HALO VPS, which cannot reach the laptop). Every client of the primary SISO Code
# server (the laptop, reached as `ssh PRIMARY_SSH`) then pairs with this machine by itself: desktop app, Agent Base, a
# browser (apps/server/src/siso/machinesRoute.ts). Agent Base's web view refuses plain http, so URL is either
#   - this machine's https address (tailscale serve), e.g. the mini; or
#   - http://127.0.0.1:PORT on the primary, with TUNNEL=SSH_ALIAS: the script installs launchd agent
#     com.siso.machine-tunnel.NAME on the primary, `ssh -N -L 127.0.0.1:PORT:127.0.0.1:LOCAL_PORT SSH_ALIAS`, for a box
#     whose server binds loopback only (the HALO VPS). LOCAL_PORT is this machine's server port (default 5490).
# Issues a 1-year bearer here holding access:write plus the standard client scopes, and writes
# { label, url, environmentId, token } under NAME in the primary's ~/.local/state/siso-code/machines.json (mode 600).
# The token is never printed. To undo: delete NAME from that file (and `launchctl bootout` its tunnel), then revoke
# the session here (`t3 auth session list` / `revoke`, label siso-machine:NAME).
set -eu
[ $# -ge 3 ] || { echo "usage: [MACHINE_SSH=alias] [TUNNEL=ssh-alias] add-machine.sh NAME URL PRIMARY_SSH [LABEL]" >&2; exit 2; }
name=$1 url=${2%/} primary=$3 tunnel=${TUNNEL:-} localPort=${LOCAL_PORT:-5490}
case $url in
  https://*) self=$url ;;
  http://127.0.0.1:*) [ -n "$tunnel" ] || { echo "refused: a loopback URL needs TUNNEL=<ssh alias of this machine>" >&2; exit 2; }
    self=http://127.0.0.1:$localPort ;;
  *) echo "refused: $url is neither https nor a loopback tunnel; Agent Base blocks plain http" >&2; exit 2 ;;
esac
# Runs a command on the machine being added (its SISO Code lives at the same paths on every box).
on_machine() { if [ -n "${MACHINE_SSH:-}" ]; then ssh "$MACHINE_SSH" "$1"; else sh -c "$1"; fi; }
N='$HOME/.local/bin/node' T='$HOME/.local/share/siso-code/app/t3/dist/bin.mjs'
descriptor=$(on_machine "curl -fsS --max-time 10 $self/.well-known/t3/environment")
field() { print -r -- "$descriptor" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).$1))"; }
environmentId=$(field environmentId)
label=${4:-$(field label)}
scopes=(access:write orchestration:read orchestration:operate settings:write providers:manage environment:maintain
  preview:operate diagnostics:read terminal:read terminal:operate source-control:write filesystem:read filesystem:write
  relay:read)
args=""; for s in $scopes; do args="$args --scope $s"; done
# The CLI prints the token followed by a blank line; keep the last non-empty line.
token=$(on_machine "T3CODE_HOME=\$HOME/.local/state/siso-code $N $T auth session issue$args --ttl 365d --label siso-machine:$name --token-only 2>/dev/null" |
  awk 'NF{t=$0} END{print t}')
[ -n "$token" ] || { echo "refused: could not issue a session on this machine" >&2; exit 1; }
if [ -n "$tunnel" ]; then
  port=${url##*:}
  ssh "$primary" "zsh -s" <<EOF
set -eu
plist=\$HOME/Library/LaunchAgents/com.siso.machine-tunnel.$name.plist
cat > \$plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.siso.machine-tunnel.$name</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/ssh</string><string>-N</string><string>-o</string><string>BatchMode=yes</string>
    <string>-o</string><string>ExitOnForwardFailure=yes</string><string>-o</string><string>ServerAliveInterval=30</string>
    <string>-o</string><string>ServerAliveCountMax=3</string>
    <string>-L</string><string>127.0.0.1:$port:127.0.0.1:$localPort</string><string>$tunnel</string>
  </array>
  <key>KeepAlive</key><true/><key>RunAtLoad</key><true/><key>ThrottleInterval</key><integer>10</integer>
  <key>StandardErrorPath</key><string>/tmp/com.siso.machine-tunnel.$name.log</string>
</dict></plist>
PLIST
launchctl bootout gui/\$(id -u)/com.siso.machine-tunnel.$name 2>/dev/null || true
launchctl bootstrap gui/\$(id -u) \$plist
for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -o /dev/null --max-time 3 $url/.well-known/t3/environment 2>/dev/null && break; sleep 1; done
curl -fsS -o /dev/null --max-time 5 $url/.well-known/t3/environment && echo "tunnel up: $url"
EOF
fi
printf '%s\n%s\n%s\n%s\n%s\n' "$name" "$label" "$url" "$environmentId" "$token" | ssh "$primary" 'python3 -c "
import json, os, sys
name, label, url, env, token = sys.stdin.read().split(chr(10))[:5]
path = os.path.expanduser(\"~/.local/state/siso-code/machines.json\")
try:
    machines = json.load(open(path))
except Exception:
    machines = {}
machines[name] = {\"label\": label, \"url\": url, \"environmentId\": env, \"token\": token}
os.umask(0o077)
tmp = path + \".tmp\"
json.dump(machines, open(tmp, \"w\"), indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, path)
print(\"added\", name, url, env)
"'
