// SISO: the agent infrastructure's live state, read from Agent Base's node on the laptop (127.0.0.1:5401) through this
// server's relay (apps/server/src/siso/usageRoute.ts), so a phone sees it too: every agent (seats, owners, where each
// runs) and the nav's workspaces (the folders). T3 draws it; Agent Base still runs the agents.
import { useEffect, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";

export type SisoStatus = "working" | "needs" | "done" | "idle" | "failed";

export type SisoAgent = {
  id: string;
  name: string;
  status: SisoStatus;
  zero?: boolean;
  a0?: boolean;
  main?: boolean;
  navOwner?: boolean;
  navParentId?: string | null;
  navHelpers?: number;
  navOffline?: boolean;
  row?: string;
  workspace?: string | null;
  project?: string | null;
  cwd?: string | null;
  /** The Claude session the seat runs (siso-host's, or the one it handed to SISO Code). */
  session?: string | null;
  /** The SISO Code thread pinned as the seat (t3-seats.json `thread`); opened before anything else. */
  thread?: string | null;
  host?: { state?: string } | null;
  machine?: string | null;
  machineKey?: string | null;
  tool?: string | null;
  serviceHost?: {
    state?: string;
    asleepAt?: number | null;
    park?: { status: string; resetAt: number | null } | null;
  } | null;
};

export type SisoWorkspace = {
  id: string;
  name: string;
  parent?: string | null;
  nav?: boolean;
  order: number;
  color: string;
  logo?: string | null;
  /** The group's head seat. */
  owner?: string | null;
};

type Snapshot = { agents: SisoAgent[]; workspaces: SisoWorkspace[] };

const POLL_MS = 5000;
let shared: Snapshot | null = null;
const listeners = new Set<(s: Snapshot) => void>();
let timer: number | undefined;
let etag = "";

async function pull() {
  if (document.visibilityState === "hidden") return;
  try {
    const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/agents"), {
      credentials: "include",
      cache: "no-store",
      headers: etag ? { "if-none-match": etag } : {},
    });
    if (res.status === 304 || !res.ok) return;
    etag = res.headers.get("etag") ?? "";
    const body = (await res.json()) as Partial<Snapshot>;
    shared = { agents: body.agents ?? [], workspaces: body.workspaces ?? [] };
    for (const l of listeners) l(shared);
  } catch {
    // Agent Base is down: keep the last tree; the next poll retries.
  }
}

/** One poll for the whole app, paused while the window is hidden. */
export function useAgentBase(): Snapshot | null {
  const [snap, setSnap] = useState(shared);
  useEffect(() => {
    listeners.add(setSnap);
    if (listeners.size === 1) {
      void pull();
      timer = window.setInterval(() => void pull(), POLL_MS);
      document.addEventListener("visibilitychange", pull);
    }
    return () => {
      listeners.delete(setSnap);
      if (listeners.size === 0) {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", pull);
      }
    };
  }, []);
  return snap;
}

type FaceStatus = "working" | "waiting" | "needs-shaan" | "blocked" | "done" | "offline";
const FACE_STATUS: Record<SisoStatus, FaceStatus> = {
  working: "working",
  needs: "needs-shaan",
  done: "done",
  idle: "waiting",
  failed: "blocked",
};

/** Agent Base's faceFor: the face package's props for one agent. */
export function faceFor(a: SisoAgent) {
  const tool = (a.tool ?? "").toLowerCase();
  const family = tool.includes("codex")
    ? ("codex" as const)
    : tool.includes("claude")
      ? ("claude" as const)
      : undefined;
  return {
    name: a.name,
    ...(a.project ? { project: a.project } : {}),
    status: FACE_STATUS[a.status] ?? ("offline" as const),
    ...(family ? { family } : {}),
    ...(a.serviceHost?.state === "asleep" ? { paused: true } : {}),
  };
}
