// SISO: a group's page (Agent Zero, 14 Oct): every seat in an org chart group side by side, each with its brief's
// headline, its top open tasks and its last log line, read live from `<home>/.agents/` like the seat page.
import { useNavigate } from "@tanstack/react-router";
import { UsersIcon } from "lucide-react";

import { SidebarInset } from "../components/ui/sidebar";
import { faceFor, useAgentBase, type SisoAgent } from "./agentBase";
import { AgentFace } from "./halo-face/living-assets";
import { useSeatData } from "./SeatPage";

/** The group-page link in an org chart group row; a span so it can sit inside the row's button. */
export function GroupPageLink({ id, name }: { id: string; name: string }) {
  const navigate = useNavigate();
  return (
    <span
      role="link"
      tabIndex={0}
      className="siso-org__page"
      aria-label={`${name}: every seat side by side`}
      data-testid="siso-group-page-link"
      onClick={(e) => {
        e.stopPropagation();
        void navigate({ to: "/siso/group/$group", params: { group: id } });
      }}
    >
      <UsersIcon size={12} />
    </span>
  );
}

/** The brief's one-line job: the first line under "## The job", else its first plain line (no title, comment or
    "**Label:**" line), without markdown marks. */
const headline = (brief: string | null) => {
  if (!brief) return null;
  const lines = brief.split("\n").map((l) => l.trim());
  const job = lines.findIndex((l) => /^##\s+the job/i.test(l));
  const plain = (l: string) => l.length > 0 && !/^(#|<!--|\*\*[^*]+:\*\*)/.test(l);
  const line = (job >= 0 ? lines.slice(job + 1) : lines).find(plain);
  return line?.replace(/\*\*|`/g, "") ?? null;
};

function SeatCard({ agent, head }: { agent: SisoAgent; head: boolean }) {
  const navigate = useNavigate();
  const { data } = useSeatData(undefined, agent.cwd);
  const open = (data?.tasks ?? []).filter((t) => t.status !== "done");
  const top = [
    ...open.filter((t) => t.status === "doing"),
    ...open.filter((t) => t.status === "blocked"),
    ...open.filter((t) => t.status === "todo"),
  ].slice(0, 4);
  return (
    <button
      type="button"
      onClick={() => void navigate({ to: "/siso/seat/$seat", params: { seat: agent.name } })}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 p-3 text-left hover:bg-muted/30"
    >
      <div className="flex items-center gap-2">
        <AgentFace {...faceFor(agent)} size={24} />
        <span className="truncate text-sm font-medium">{agent.name}</span>
        {head ? <span className="text-xs text-muted-foreground">head</span> : null}
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {data?.tasks ? `${open.length} open` : ""}
        </span>
      </div>
      <div className="line-clamp-2 text-xs">{headline(data?.brief ?? null) ?? "No brief yet."}</div>
      <ul className="flex flex-col gap-1 text-xs">
        {top.map((t) => (
          <li
            key={t.id}
            className={`truncate ${t.status === "blocked" ? "text-error" : t.status === "doing" ? "" : "text-muted-foreground"}`}
          >
            {t.status === "doing" ? "Doing · " : t.status === "blocked" ? "Blocked · " : ""}
            {t.title}
          </li>
        ))}
        {data && top.length === 0 ? (
          <li className="text-muted-foreground">No open tasks.</li>
        ) : null}
      </ul>
      <div className="truncate font-mono text-xs text-muted-foreground">
        {data?.log?.[0]?.replace(/^[-*]\s*/, "") ?? "No log yet."}
      </div>
    </button>
  );
}

export function SisoGroupPage({ id }: { id: string }) {
  const snap = useAgentBase();
  const group = snap?.workspaces.find((w) => w.id === id);
  if (!snap || !group) {
    return (
      <SidebarInset>
        <div className="m-8 text-sm text-muted-foreground">
          {snap ? `No group ${id}.` : "Reading seats…"}
        </div>
      </SidebarInset>
    );
  }
  const head = group.owner?.toUpperCase();
  const seats = snap.agents
    .filter((a) => a.workspace === id && a.navOwner)
    .toSorted(
      (a, b) => Number(b.name.toUpperCase() === head) - Number(a.name.toUpperCase() === head),
    );
  return (
    <SidebarInset
      className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both"
      data-testid="siso-group-page"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-8">
        <h1 className="text-lg font-semibold">{group.name}</h1>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
          {seats.map((a) => (
            <SeatCard key={a.id} agent={a} head={a.name.toUpperCase() === head} />
          ))}
        </div>
      </div>
    </SidebarInset>
  );
}
