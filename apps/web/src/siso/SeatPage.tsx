// SISO: a seat's page (Shaan, 14 Oct: "I can click on Agent Zero and ... see the threads that we've spun up for the
// agents ... see where we are, see what we achieved, see what's left"). Its brief, task board and log from
// `<home>/.agents/` (read live; any agent may edit them), then its own thread, every thread it spun up (sub-agents and
// threads it launched: their first message came from the seat's thread) and the seats under it. Data:
// apps/server/src/siso/seatRoute.ts, SISO Code's thread shells, Agent Base's seat list.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { LayoutGridIcon } from "lucide-react";

import ChatMarkdown from "../components/ChatMarkdown";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { SidebarInset } from "../components/ui/sidebar";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { useThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { faceFor, useAgentBase, type SisoAgent } from "./agentBase";
import { AgentFace } from "./halo-face/living-assets";
import { SeatPages } from "./ThreadPages";

export type Task = { id: string; title: string; status: string; by?: string; updated?: string };
type SeatData = {
  launched: Array<{ threadId: string; at: string }>;
  brief: string | null;
  tasks: Task[] | null;
  log: string[] | null;
};
type Live = "working" | "needs" | "failed" | "idle";

const liveOf = (t: EnvironmentThreadShell): Live =>
  t.hasPendingApprovals || t.hasPendingUserInput
    ? "needs"
    : threadRuntimeIsActive(t.runtime)
      ? "working"
      : t.latestRun?.status === "failed"
        ? "failed"
        : "idle";
const DOT: Record<Live, string> = {
  working: "bg-success",
  needs: "bg-warning",
  failed: "bg-error",
  idle: "bg-muted-foreground/40",
};
export const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(m)) return "";
  if (m < 1) return "now";
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};
/** The seat's own SISO Code thread: its pin, else the thread carrying its Claude session. */
const seatThreadOf = (a: SisoAgent, shells: ReadonlyArray<EnvironmentThreadShell>) =>
  (a.thread ? shells.find((t) => t.id === a.thread) : undefined) ??
  (a.session ? shells.find((t) => t.id.endsWith(`:${a.session}`)) : undefined);

/** The seat-page link in an org chart row; a span so it can sit inside the row's button. */
export function SeatPageLink({ name }: { name: string }) {
  const navigate = useNavigate();
  return (
    <span
      role="link"
      tabIndex={0}
      className="siso-org__page"
      aria-label={`${name}'s page: brief, tasks, threads`}
      data-testid="siso-seat-page-link"
      onClick={(e) => {
        e.stopPropagation();
        void navigate({ to: "/siso/seat/$seat", params: { seat: name } });
      }}
    >
      <LayoutGridIcon size={12} />
    </span>
  );
}

export function useSeatData(thread: string | undefined, cwd: string | null | undefined) {
  const [data, setData] = useState<SeatData | null>(null);
  const latest = useRef("");
  const pull = useCallback(async () => {
    const q: Record<string, string> = {};
    if (thread) q.thread = thread;
    if (cwd) q.cwd = cwd;
    const asked = `${thread}|${cwd}`;
    latest.current = asked;
    try {
      // The query goes in searchParams: a "?" inside the pathname is encoded and the server answers the app page.
      const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/seat", q), {
        credentials: "include",
        cache: "no-store",
      });
      // A slower answer to an earlier ask (before the seat list loaded) must not overwrite this one.
      if (res.ok && latest.current === asked) setData((await res.json()) as SeatData);
    } catch {
      // Offline: keep what we have; the next pull retries.
    }
  }, [thread, cwd]);
  useEffect(() => {
    void pull();
    // The files change under us (other agents); re-read while the page is open and visible.
    const timer = window.setInterval(
      () => document.visibilityState === "visible" && void pull(),
      15_000,
    );
    return () => window.clearInterval(timer);
  }, [pull]);
  return { data, pull };
}

const COLUMNS = [
  { key: "todo", label: "To do" },
  { key: "doing", label: "Doing" },
  { key: "done", label: "Done" },
] as const;

function TaskBoard({
  tasks,
  cwd,
  onAdded,
}: {
  tasks: Task[] | null;
  cwd: string;
  onAdded: () => void;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/seat/task"), {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd, title }),
      });
      if (res.ok) {
        setTitle("");
        onAdded();
      }
    } finally {
      setBusy(false);
    }
  };
  const list = tasks ?? [];
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-2">
        {COLUMNS.map((c) => {
          const items = list.filter((t) =>
            c.key === "todo" ? t.status === "todo" || t.status === "blocked" : t.status === c.key,
          );
          return (
            <div
              key={c.key}
              className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 p-2"
            >
              <div className="text-xs text-muted-foreground">
                {c.label} <span className="tabular-nums">{items.length}</span>
              </div>
              {items.map((t) => (
                <div
                  key={t.id}
                  className={`flex flex-col gap-0.5 rounded-md border px-2 py-1.5 text-xs ${
                    t.status === "blocked"
                      ? "border-error/50 bg-error-surface text-error"
                      : "border-border/50 bg-muted/30"
                  }`}
                >
                  <span>
                    {t.status === "blocked" ? "Blocked · " : ""}
                    {t.title}
                  </span>
                  {t.by || t.updated ? (
                    <span className="text-muted-foreground">
                      {[t.by, t.updated && ago(t.updated)].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="flex gap-2">
        <Input
          size="sm"
          value={title}
          placeholder="Add a task"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void add()}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !title.trim()}
          onClick={() => void add()}
        >
          Add
        </Button>
      </div>
      {tasks === null ? (
        <div className="text-xs text-muted-foreground">
          No TASKS.json yet; adding a task creates it.
        </div>
      ) : null}
    </div>
  );
}

type Hub = {
  id: string;
  name: string;
  subdomain: string | null;
  stage: string;
  stageKind: "idea" | "research" | "spec" | "building" | "live";
  seat: string | null;
  open: number | null;
};
const STAGE_BADGE = {
  live: "success",
  building: "warning",
  spec: "info",
  research: "secondary",
  idea: "outline",
} as const;

/** ECOSYSTEM's hub board: siso-os-release/ecosystem/hubs.json, one row per hub (apps/server/src/siso/seatRoute.ts). */
function HubBoard() {
  const navigate = useNavigate();
  const [hubs, setHubs] = useState<Hub[] | null>(null);
  useEffect(() => {
    void fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/hubs"), { credentials: "include" })
      .then((r) => (r.ok ? (r.json() as Promise<{ hubs: Hub[] }>) : null))
      .then((d) => d && setHubs(d.hubs))
      .catch(() => {});
  }, []);
  if (!hubs) return <div className="text-xs text-muted-foreground">Reading hubs.json…</div>;
  return (
    <div className="flex flex-col rounded-lg border border-border/60" data-testid="siso-hub-board">
      {hubs.map((h) => (
        <div
          key={h.id}
          className="grid grid-cols-[8rem_6rem_1fr_8rem_3rem] items-center gap-3 border-b border-border/40 px-3 py-2 text-xs last:border-b-0"
        >
          <span className="truncate text-sm font-medium">{h.name}</span>
          <Badge variant={STAGE_BADGE[h.stageKind]}>{h.stageKind}</Badge>
          <span className="truncate text-muted-foreground">
            {h.subdomain ?? "no subdomain"} · {h.stage}
          </span>
          {h.seat ? (
            <button
              type="button"
              className="truncate text-left hover:underline"
              onClick={() => void navigate({ to: "/siso/seat/$seat", params: { seat: h.seat! } })}
            >
              {h.seat}
            </button>
          ) : (
            <span className="text-muted-foreground">no seat</span>
          )}
          <span className="text-right tabular-nums text-muted-foreground">
            {h.open === null ? "–" : `${h.open} open`}
          </span>
        </div>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function ThreadRow({
  t,
  note,
  onOpen,
}: {
  t: EnvironmentThreadShell;
  note?: string | undefined;
  onOpen: (t: EnvironmentThreadShell) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(t)}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/50"
    >
      <span className={`size-2 shrink-0 rounded-full ${DOT[liveOf(t)]}`} />
      <span className="min-w-0 flex-1 truncate">{t.title}</span>
      {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {ago(t.updatedAt)}
      </span>
    </button>
  );
}

export function SisoSeatPage({ name }: { name: string }) {
  const snap = useAgentBase();
  const shells = useThreadShells();
  const environmentId = usePrimaryEnvironmentId();
  const router = useRouter();
  const navigate = useNavigate();
  const agent = snap?.agents.find((a) => a.name === name);
  const own = agent ? seatThreadOf(agent, shells) : undefined;
  const { data, pull } = useSeatData(own?.id ?? agent?.thread ?? undefined, agent?.cwd);

  const spun = useMemo(() => {
    if (!own) return [];
    const launched = new Map((data?.launched ?? []).map((l) => [l.threadId, l.at]));
    return shells
      .filter(
        (t) =>
          t.id !== own.id &&
          (launched.has(t.id) ||
            t.lineage.parentThreadId === own.id ||
            t.lineage.rootThreadId === own.id),
      )
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data?.launched, own, shells]);
  const under = useMemo(
    () =>
      (snap?.agents ?? []).filter(
        (a) =>
          agent &&
          a.id !== agent.id &&
          (agent.zero || agent.name === "Agent Zero"
            ? a.workspace === "zero"
            : a.navParentId === agent.id),
      ),
    [agent, snap?.agents],
  );
  const openThread = (t: EnvironmentThreadShell) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(t.environmentId, t.id)),
    });

  if (!snap || !agent) {
    return (
      <SidebarInset>
        <div className="m-8 text-sm text-muted-foreground">
          {snap ? `No seat named ${name}.` : "Reading seats…"}
        </div>
      </SidebarInset>
    );
  }
  return (
    <SidebarInset
      className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both"
      data-testid="siso-seat-page"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-8">
        <header className="flex items-center gap-3">
          <AgentFace {...faceFor(agent)} size={44} />
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-semibold">{agent.name}</h1>
            <div className="truncate text-xs text-muted-foreground">{agent.cwd}</div>
          </div>
          {own ? (
            <Button size="sm" onClick={() => openThread(own)}>
              Open its thread
            </Button>
          ) : null}
        </header>

        {agent.name === "ECOSYSTEM" ? (
          <Section title="Hubs">
            <HubBoard />
          </Section>
        ) : null}

        <Section title="Pages">
          <SeatPages threadRef={own ? scopeThreadRef(own.environmentId, own.id) : undefined} />
        </Section>

        <Section title="Brief">
          {data?.brief ? (
            <div className="rounded-lg border border-border/60 px-4 py-3 text-sm">
              <ChatMarkdown
                text={data.brief}
                cwd={agent.cwd ?? undefined}
                environmentId={environmentId ?? undefined}
              />
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">No .agents/BRIEF.md yet.</div>
          )}
        </Section>

        {agent.cwd ? (
          <Section title="Tasks">
            <TaskBoard tasks={data?.tasks ?? null} cwd={agent.cwd} onAdded={() => void pull()} />
          </Section>
        ) : null}

        <Section title="Log">
          {data?.log?.length ? (
            <ul className="flex flex-col gap-1 font-mono text-xs text-muted-foreground">
              {data.log.map((l, i) => (
                <li key={`${i}:${l}`} className="truncate">
                  {l.replace(/^[-*]\s*/, "")}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-xs text-muted-foreground">No .agents/LOG.md yet.</div>
          )}
        </Section>

        <Section title="Threads">
          {own ? (
            <ThreadRow t={own} note="its own" onOpen={openThread} />
          ) : (
            <div className="text-xs text-muted-foreground">No SISO Code thread yet.</div>
          )}
          {spun.length ? (
            <div className="flex flex-col">
              <div className="px-2 pt-2 text-xs text-muted-foreground">Spun up ({spun.length})</div>
              {spun.map((t) => (
                <ThreadRow
                  key={t.id}
                  t={t}
                  note={t.lineage.relationshipToParent ?? undefined}
                  onOpen={openThread}
                />
              ))}
            </div>
          ) : null}
        </Section>

        {under.length ? (
          <Section title="Seats under it">
            {under.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => void navigate({ to: "/siso/seat/$seat", params: { seat: a.name } })}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/50"
              >
                <AgentFace {...faceFor(a)} size={20} />
                <span>{a.name}</span>
              </button>
            ))}
          </Section>
        ) : null}
      </div>
    </SidebarInset>
  );
}
