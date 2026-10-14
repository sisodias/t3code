// SISO: Agent Base's Servers page (siso/PORT-MAP.md B3): every machine probed live over ssh, with its load, memory,
// disk, services, agents and tokens today. Data: Agent Base's `/api/servers`, relayed by
// apps/server/src/siso/usageRoute.ts as `/api/siso/servers`. Opened from the Servers button in the sidebar footer.
import { useEffect, useState } from "react";

import { SidebarInset } from "../components/ui/sidebar";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";

type Health = {
  state: string;
  detail: string | null;
  cpus: number | null;
  load: number[] | null;
  memTotalGb: number | null;
  memAvailGb: number | null;
  diskTotalGb: number | null;
  diskFreeGb: number | null;
  upDays: number | null;
  level: "ok" | "warn" | "bad" | "down" | string;
  why: string[];
};
type Server = {
  key: string;
  name: string;
  role: string | null;
  here: boolean;
  health: Health;
  probe: { state: string; at: number | null; error: string | null };
  agents: { count: number | null; note: string | null };
  tokensToday: { total: number } | null;
  services: { count: number; failed: number; failedNames: string[] };
};
type Servers = {
  servers: Server[];
  offBoard: Array<{ key: string; name: string; why: string }>;
  at: number;
};

const DOT: Record<string, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  bad: "bg-error",
  down: "bg-muted-foreground/40",
};
const short = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : n.toLocaleString();

function Meter({
  label,
  used,
  of,
  text,
}: {
  label: string;
  used: number;
  of: number;
  text: string;
}) {
  const pct = of > 0 ? Math.min(100, (used / of) * 100) : 0;
  const tone = pct >= 90 ? "bg-error" : pct >= 70 ? "bg-warning" : "bg-info";
  return (
    <div className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex flex-col gap-0.5">
        <span className="h-1.5 overflow-hidden rounded-full bg-muted">
          <span className={`block h-full ${tone}`} style={{ width: `${pct}%` }} />
        </span>
        <span className="text-muted-foreground">{text}</span>
      </div>
    </div>
  );
}

function ServerCard({ s }: { s: Server }) {
  const h = s.health;
  const load = h.load?.[0];
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-4">
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[h.level] ?? DOT.down}`} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            {s.name}
            {s.here ? (
              <span className="ml-2 text-xs text-muted-foreground">this machine</span>
            ) : null}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {[
              s.role,
              h.cpus ? `${h.cpus} cores` : null,
              h.upDays ? `up ${Math.round(h.upDays)} days` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
      </div>
      {h.state === "unreachable" || load === undefined ? (
        <div className="text-xs text-muted-foreground">{h.detail ?? "No reading yet."}</div>
      ) : (
        <div className="flex flex-col gap-2">
          <Meter
            label="Load"
            used={load}
            of={h.cpus ?? 1}
            text={`${load.toFixed(1)} on ${h.cpus} cores`}
          />
          {h.memTotalGb ? (
            <Meter
              label="Memory"
              used={h.memTotalGb - (h.memAvailGb ?? 0)}
              of={h.memTotalGb}
              text={`${h.memAvailGb?.toFixed(1)} GB free of ${h.memTotalGb}`}
            />
          ) : null}
          {h.diskTotalGb ? (
            <Meter
              label="Disk"
              used={h.diskTotalGb - (h.diskFreeGb ?? 0)}
              of={h.diskTotalGb}
              text={`${h.diskFreeGb?.toFixed(0)} GB free of ${Math.round(h.diskTotalGb)}`}
            />
          ) : null}
        </div>
      )}
      <div className="flex flex-col gap-1 text-xs">
        <span>
          {s.services.count} services
          {s.services.failed > 0 ? (
            <span className="text-error"> · {s.services.failed} failed</span>
          ) : null}
        </span>
        {s.services.failedNames.length ? (
          <span className="truncate text-error">{s.services.failedNames.join(", ")}</span>
        ) : null}
        <span className="text-muted-foreground">
          {s.agents.count === null
            ? (s.agents.note ?? "agents not read")
            : `${s.agents.count} agents`}
          {s.tokensToday ? ` · ${short(s.tokensToday.total)} tokens today` : ""}
        </span>
        {h.level !== "ok" && h.why.length ? (
          <span className="truncate text-warning">{h.why[0]}</span>
        ) : null}
      </div>
    </div>
  );
}

export function SisoServersPage() {
  const [data, setData] = useState<Servers | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const pull = () =>
      fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/servers"), { credentials: "include" })
        .then(async (r) => {
          if (!live) return;
          if (r.ok) setData((await r.json()) as Servers);
          else setError(r.status === 502 ? "Agent Base is not answering." : `HTTP ${r.status}`);
        })
        .catch(() => live && setError("Offline."));
    void pull();
    const timer = window.setInterval(
      () => document.visibilityState === "visible" && void pull(),
      30_000,
    );
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  const servers = data?.servers ?? [];
  const answering = servers.filter((s) => s.probe.state === "ok").length;
  const services = servers.reduce((n, s) => n + s.services.count, 0);
  const failed = servers.reduce((n, s) => n + s.services.failed, 0);
  const tokens = servers.reduce((n, s) => n + (s.tokensToday?.total ?? 0), 0);
  return (
    <SidebarInset
      className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both"
      data-testid="siso-servers-page"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">Servers</h1>
          <p className="text-xs text-muted-foreground">
            Each machine probed live over ssh by Agent Base: its room, its services and who runs
            there.
          </p>
        </header>
        {!data ? (
          <div className="text-sm text-muted-foreground">{error ?? "Probing machines…"}</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ["Machines answering", `${answering} of ${servers.length}`],
                ["Services", `${services}${failed ? ` · ${failed} failed` : ""}`],
                ["Tokens today", short(tokens)],
                ["Off the board", String(data.offBoard.length)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-border/60 px-3 py-2">
                  <div className="text-xs text-muted-foreground">{k}</div>
                  <div className="text-lg font-semibold tabular-nums">{v}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
              {servers.map((s) => (
                <ServerCard key={s.key} s={s} />
              ))}
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}
