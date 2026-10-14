# ADR 0001: seats that run on the Mac mini

14 Oct 2026, AGENT-BASE. Status: accepted, being built.

## Why

Shaan wants the mini's compute used so the laptop has room for HALO and his own work. The research seats (AGENTS-HUB,
SISO-BENCH, SISO-VOICE, PEOPLE-GRAPH, VIDEO-HUB, SOFTWARE-HUB) fan out Haiku sub-agents, and those overloaded the
laptop. Measured 14 Oct: a send waited p95 26 s for its provider turn, because the git checkpoints and Claude CLI
spawns of everyone's turns queue for one loaded CPU.

## What T3 already has (read in the code; nothing new invented)

- A client can be connected to several T3 servers ("environments"). Settings > Connections > Add environment takes a
  one-time `t3 pair` link from the other server; the browser saves the bearer credential in its own IndexedDB
  (`apps/web/src/connection/storage.ts`) and talks to that server directly. The laptop server never proxies.
- The sidebar merges threads from every connected environment; each thread is addressed by `environmentId` +
  `threadId` (`packages/client-runtime/src/state/threadShell.ts`, `Sidebar.tsx`).
- A server cannot create threads on another server: the MCP tools (`t3_thread_launch`, `t3_thread_send`) act on their
  own environment only.

## Decision

1. The mini runs its own SISO Code server: the same `laptop-<sha>` release, installed by `siso/install-laptop.sh` under
   launchd `com.siso.code` on the mini. It binds to the mini's tailnet address (`--host 100.66.34.21`), never 0.0.0.0,
   so only Shaan's tailnet reaches it. Its threads run Claude from the mini's own `~/.claude-siso` login.
2. Shaan's laptop app pairs it once (Connections > Add environment, one link). From then on, mini threads sit in the
   same sidebar and org chart, and he clicks and drives them as if they were local.
3. A seat says where it runs: `host: "laptop" | "mini"` in `t3-seats.json` (absent = laptop), next to its `thread`.
   The org chart shows "mini" on such a seat and opens its thread in the mini's environment (matched by the
   environment id the mini's server reports).
4. Repos a mini seat works in are cloned on the mini at the same paths (`~/SISO_Workspace/...`, blobless), and work
   comes back the usual way: branches and PRs on GitHub. Nothing is synced by copying files.
5. Agent Zero reaches a mini seat through the mini server's own MCP endpoint (its `t3_thread_send`), not the laptop's.

## Not chosen

- Running the provider CLI on the mini over ssh from the laptop server: there is no remote-process seam in the
  adapters, and the checkpoints (git on the laptop's disk) would still load the laptop.
- One server reaching into the other's database or relaying RPC: T3 deliberately keeps environments separate.

## Costs and limits

- The pairing lives in one browser profile; another browser or the phone pairs on its own (same one link).
- The mini has 18 GB free (ESTATE is clearing it); clones are blobless and only for seats that move.
- A seat's thread history stays on the server it ran on. Moving a seat starts a fresh thread there, seeded with the
  seat's brief and handoff, which already live in files.
