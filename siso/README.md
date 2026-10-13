# SISO Code

T3 Code ([pingdotgg/t3code](https://github.com/pingdotgg/t3code), MIT) as the base, SISO's parts on top. Shown in
Agent Base as the **SISO Code** module (Agent Base's `modules/siso-code`), beside Agent Base itself.

- `upstream` is T3 (push disabled); `origin` is `sisodias/siso-code`. `main` = T3's main plus our commits.
- Our code lives here under `siso/` and in new files. Edits to T3's own files stay few and small (the list is below), so
  their updates merge cleanly. Anything general goes back to T3 as a pull request.
- Runs on Shaan's laptop: launchd `com.siso.code` there (127.0.0.1:5490, state in `~/.local/state/siso-code`), from a
  production copy in `~/.local/share/siso-code/app/t3` (server, its node_modules, and the web files as `dist/client`).
  `siso/release.sh install` (on the laptop, at origin/main) builds that copy, publishes it as a GitHub release
  `laptop-<sha>` and installs it; `siso/install-laptop.sh [tag]` installs a published one and restarts the server. It ran on the mini first; the laptop
  is ~300 ms from the mini, so every file and call crawled (13 Oct: "surely we should be running T3 code on my laptop").
- What comes over from Agent Base, and in what order: `siso/PORT-MAP.md`.
- `siso/sync-upstream.sh` (launchd `com.siso.code-sync`, nightly 04:30): merge T3's main, build, publish the laptop build; on a conflict
  or a failed build it stops, leaves the running build alone and tells Agent Zero.

## Our edits to T3's files

Each is marked `SISO:` in the file. On a merge conflict, keep theirs and redo ours.

- `apps/web/src/components/sidebar/SidebarChrome.tsx` (`SidebarBrandMark`): "SISO" in place of the T3 wordmark.
- `apps/web/src/branding.ts` (`APP_BASE_NAME`): "SISO Code" (window title, About).
- `apps/web/src/components/Sidebar.tsx`: `<SisoOrgTree />` (`apps/web/src/siso/OrgTree.tsx`) first inside the sidebar's scroll:
  Agent Base's org tree drawn natively (faces from the vendored `apps/web/src/siso/halo-face`, data from Agent Base's
  `/api/agents`), then T3's threads; opening an agent opens its project here. (The iframe version is in `siso/_archive/`.)
- `apps/web/src/main.tsx`: loads `apps/web/src/siso/siso.css` after T3's styles.
- `apps/web/src/components/chat/ChatComposer.tsx`: `<SisoComposerHud />` (`apps/web/src/siso/ComposerHud.tsx`) in the
  composer footer: context %, the thread's auto-compact point, the plan's 5-hour and weekly limits, and the mic.
- `apps/web/src/components/chat/composerProviderState.tsx` (`keepAutoCompact`): T3 sends only option ids its model
  descriptors know, so the thread's `autoCompactWindow` option is carried along for Claude.
- `apps/server/src/claudeModelOptions.ts` and `ClaudeAdapterV2.ts`: the thread's `autoCompactWindow` becomes the SDK
  setting and beats the instance's "Auto-compact after" (`apps/server/src/siso/autoCompact.ts`).
- `apps/server/src/server.ts`: `/api/siso/voice/transcribe` (`apps/server/src/siso/voiceRoute.ts`), which hands the
  mic's recording to Agent Base's voice service on :5401 (it has no CORS, and this also serves remote clients).
- The Halo rim on the details card and composer is CSS only, in `siso.css`, keyed on T3's data attributes.
