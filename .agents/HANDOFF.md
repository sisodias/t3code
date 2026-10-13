# SISO Code: where work stands

Owner: AGENT-BASE seat (laptop, from 14 Oct). Plan: `siso/PLAN.md`; what comes over from Agent Base: `siso/PORT-MAP.md`.

## 14 Oct

- Done: #10 Library starts shut with its own icon; PORT-MAP; `siso/release.sh install` builds, publishes and installs the
  laptop copy (`siso/install-laptop.sh [tag]` installs a published one).
- The fork's GitHub CI never runs (T3's workflows wait for runners we lack). Proof is local: `tsc-rs --noEmit` in
  `apps/web`, then the production build in `release.sh`.
- `vp lint` on `siso/OrgTree.tsx` flags our `siso-org__*` classes (shadcn/no-unknown-classes) and native `title`s; known,
  not yet fixed.
- Building elsewhere: branch `siso/nav-orb-context` (composer HUD, orb border, auto-compact point, voice). When its PR
  appears: review, merge, `siso/release.sh install`.
- Next from PORT-MAP: 6 accounts popover, 7 needs-you bell.
