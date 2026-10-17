#!/bin/zsh
# add-machine.sh NAME HTTPS_URL PRIMARY_SSH [LABEL]: run on the machine being added (e.g. the mini). Every client of
# the primary SISO Code server (the laptop, reached as `ssh PRIMARY_SSH`) then pairs with this machine by itself:
# desktop app, Agent Base, a browser (apps/server/src/siso/machinesRoute.ts). HTTPS_URL is this machine's https
# address (tailscale serve); Agent Base's web view refuses plain http. Issues a 1-year bearer here holding access:write
# plus the standard client scopes, and writes { label, url, environmentId, token } under NAME in the primary's
# ~/.local/state/siso-code/machines.json (mode 600). The token is never printed. To undo: delete NAME from that file
# and revoke the session here (`t3 auth session list` / `revoke`, label siso-machine:NAME).
set -eu
[ $# -ge 3 ] || { echo "usage: add-machine.sh NAME HTTPS_URL PRIMARY_SSH [LABEL]" >&2; exit 2; }
name=$1 url=${2%/} primary=$3
case $url in https://*) ;; *) echo "refused: $url is not https; Agent Base blocks plain http" >&2; exit 2 ;; esac
N=$HOME/.local/bin/node T=$HOME/.local/share/siso-code/app/t3/dist/bin.mjs
export T3CODE_HOME=$HOME/.local/state/siso-code
environmentId=$(curl -fsS --max-time 10 "$url/.well-known/t3/environment" |
  $N -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).environmentId))')
label=${4:-$(curl -fsS --max-time 10 "$url/.well-known/t3/environment" |
  $N -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).label))')}
scopes=(access:write orchestration:read orchestration:operate settings:write providers:manage environment:maintain
  preview:operate diagnostics:read terminal:read terminal:operate source-control:write filesystem:read filesystem:write
  relay:read)
args=(); for s in $scopes; do args+=(--scope $s); done
# The CLI prints the token followed by a blank line; keep the last non-empty line.
token=$($N $T auth session issue $args --ttl 365d --label "siso-machine:$name" --token-only 2>/dev/null |
  awk 'NF{t=$0} END{print t}')
[ -n "$token" ] || { echo "refused: could not issue a session on this machine" >&2; exit 1; }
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
