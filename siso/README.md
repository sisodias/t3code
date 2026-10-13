# SISO Code

T3 Code ([pingdotgg/t3code](https://github.com/pingdotgg/t3code), MIT) as the base, SISO's parts on top. Shown in
Agent Base as the **SISO Code** module (Agent Base's `modules/siso-code`), beside Agent Base itself.

- `upstream` is T3 (push disabled); `origin` is `sisodias/siso-code`. `main` = T3's main plus our commits.
- Our code lives here under `siso/` and in new files. Edits to T3's own files stay few and small (the list is below), so
  their updates merge cleanly. Anything general goes back to T3 as a pull request.
- Runs on the Mac mini: launchd `com.siso.code` (100.66.34.21:5490, state in `~/.local/state/siso-code`). The laptop sees
  it at 127.0.0.1:5490 through launchd `com.siso.code-tunnel`.
- `siso/sync-upstream.sh` (launchd `com.siso.code-sync`, nightly 04:30): merge T3's main, build, restart; on a conflict
  or a failed build it stops, leaves the running build alone and tells Agent Zero.

## Our edits to T3's files

None yet.
