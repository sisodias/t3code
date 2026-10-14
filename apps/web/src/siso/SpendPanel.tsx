// SISO: Agent Base's Tokens page, brought over as a panel at the top of T3's Usage page (siso/PORT-MAP.md B1).
// Every login we hold: plan limits (5-hour and weekly), spend today / this week / this month / all time, per login and
// model, the last 30 days and the hour of day. Data: Agent Base's transcript scan relayed by
// apps/server/src/siso/usageRoute.ts (`/api/siso/tokens`); limits come from the same relay as the context hover.
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { useEffect, useMemo, useState } from "react";

import { Button } from "../components/ui/button";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { usePrimarySettings } from "../hooks/useSettings";
import { SisoPlans } from "./PlansCard";

type Sum = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cost: number;
  messages: number;
};
type Model = { model: string; total: number; cost: number };
type Account = {
  id: string;
  name: string;
  kind: string;
  today: Sum;
  week: Sum;
  month: Sum;
  allTime: Sum;
  models: Model[];
  modelsToday?: Model[];
  modelsWeek?: Model[];
};
type Tokens = {
  at: number;
  ranges: { today: string; timeZone: string };
  overall: Record<Range, Sum>;
  accounts: Account[];
  daily: Array<{ day: string; total: number; cost: number; byAccount: Record<string, number> }>;
  hourOfDay: Array<{ hour: number; total: number }>;
};
type Range = "today" | "week" | "month" | "allTime";

const RANGES: ReadonlyArray<{ key: Range; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "allTime", label: "All time" },
];
// One theme colour per login, in the order the logins are listed.
const SWATCH = [
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-primary",
  "bg-error",
  "bg-muted-foreground",
];

const usd = (n: number) =>
  n >= 1000 ? `$${Math.round(n).toLocaleString()}` : `$${n.toFixed(n >= 100 ? 0 : 2)}`;
const short = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)}B`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)}M`
      : n >= 1e3
        ? `${Math.round(n / 1e3)}k`
        : String(n);

function useTokens() {
  const [data, setData] = useState<Tokens | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const pull = () =>
      fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/tokens"), { credentials: "include" })
        .then(async (r) => {
          if (!live) return;
          if (r.ok) setData((await r.json()) as Tokens);
          else setError(r.status === 502 ? "Agent Base is not answering." : `HTTP ${r.status}`);
        })
        .catch(() => live && setError("Offline."));
    void pull();
    const timer = window.setInterval(
      () => document.visibilityState === "visible" && void pull(),
      60_000,
    );
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  return { data, error };
}

export function SisoSpend() {
  const { data, error } = useTokens();
  const settings = usePrimarySettings();
  const [range, setRange] = useState<Range>("today");
  const accounts = useMemo(
    () => (data?.accounts ?? []).toSorted((a, b) => b.allTime.total - a.allTime.total),
    [data],
  );
  const swatch = (id: string) => SWATCH[accounts.findIndex((a) => a.id === id) % SWATCH.length];
  const models = useMemo(() => {
    const merged = new Map<string, Model>();
    for (const a of accounts) {
      const list = range === "today" ? a.modelsToday : range === "week" ? a.modelsWeek : a.models;
      for (const m of list ?? []) {
        const cur = merged.get(m.model) ?? { model: m.model, total: 0, cost: 0 };
        merged.set(m.model, { ...cur, total: cur.total + m.total, cost: cur.cost + m.cost });
      }
    }
    return [...merged.values()].toSorted((a, b) => b.cost - a.cost).slice(0, 8);
  }, [accounts, range]);

  if (!data) {
    return (
      <section className="mb-8 text-sm text-muted-foreground" data-testid="siso-spend">
        {error ?? "Reading spend from Agent Base…"}
      </section>
    );
  }
  const sum = data.overall[range];
  const rows = accounts.filter((a) => a[range].total > 0);
  const peak = Math.max(1, ...data.daily.map((d) => d.total));
  const hourPeak = Math.max(1, ...data.hourOfDay.map((h) => h.total));
  return (
    <section className="mb-10 flex flex-col gap-5" data-testid="siso-spend">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-medium">Every login, from Agent Base</h2>
        {RANGES.map((r) => (
          <Button
            key={r.key}
            size="xs"
            variant={range === r.key ? "default" : "outline"}
            onClick={() => setRange(r.key)}
          >
            {r.label}
          </Button>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
            <div className="flex flex-col">
              <span className="text-4xl font-semibold tabular-nums">{usd(sum.cost)}</span>
              <span className="text-xs text-muted-foreground">at API prices</span>
            </div>
            <div className="flex flex-col">
              <span className="text-2xl font-semibold tabular-nums">{short(sum.total)}</span>
              <span className="text-xs text-muted-foreground">
                tokens · {short(sum.input)} in · {short(sum.output)} out · {short(sum.cacheRead)}{" "}
                cache read · {short(sum.cacheWrite)} cache write · {sum.messages.toLocaleString()}{" "}
                messages
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-xs text-muted-foreground">By login</div>
            {rows.map((a) => (
              <div
                key={a.id}
                className="grid grid-cols-[10rem_1fr_5rem_4.5rem] items-center gap-3 text-xs"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`size-2 shrink-0 rounded-full ${swatch(a.id)}`} />
                  <span className="truncate">{a.name}</span>
                </span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <span
                    className={`block h-full ${swatch(a.id)}`}
                    style={{ width: `${(a[range].total / Math.max(1, sum.total)) * 100}%` }}
                  />
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {short(a[range].total)}
                </span>
                <span className="text-right tabular-nums">{usd(a[range].cost)}</span>
              </div>
            ))}
            {rows.length === 0 ? (
              <div className="text-xs text-muted-foreground">Nothing spent in this range.</div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-xs text-muted-foreground">
              By model{range === "month" ? " (all time)" : ""}
            </div>
            {models.map((m) => (
              <div key={m.model} className="grid grid-cols-[1fr_5rem_4.5rem] gap-3 text-xs">
                <span className="truncate font-mono">{m.model}</span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {short(m.total)}
                </span>
                <span className="text-right tabular-nums">{usd(m.cost)}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-xs text-muted-foreground">Last 30 days, by login</div>
            <div className="flex h-28 items-end gap-0.5">
              {data.daily.map((d) => (
                <div
                  key={d.day}
                  className="flex min-w-0 flex-1 flex-col-reverse overflow-hidden rounded-sm"
                  style={{ height: `${(d.total / peak) * 100}%` }}
                  aria-label={`${d.day}: ${short(d.total)} tokens, ${usd(d.cost)}`}
                >
                  {Object.entries(d.byAccount).map(([id, n]) => (
                    <span
                      key={id}
                      className={`block w-full ${swatch(id)}`}
                      style={{ height: `${(n / Math.max(1, d.total)) * 100}%` }}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{data.daily[0]?.day}</span>
              <span>peak {short(peak)} / day</span>
              <span>today</span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-xs text-muted-foreground">
              When in the day ({data.ranges.timeZone})
            </div>
            <div className="flex h-14 items-end gap-0.5">
              {data.hourOfDay.map((h) => (
                <span
                  key={h.hour}
                  className="block min-w-0 flex-1 rounded-sm bg-info/70"
                  style={{ height: `${(h.total / hourPeak) * 100}%` }}
                  aria-label={`${h.hour}:00 ${short(h.total)} tokens`}
                />
              ))}
            </div>
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>00</span>
              <span>06</span>
              <span>12</span>
              <span>18</span>
              <span>23</span>
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          <div className="text-xs text-muted-foreground">Plan limits</div>
          <div className="rounded-lg border border-border/60 py-1">
            <SisoPlans
              provider={"claudeAgent" as ProviderDriverKind}
              instanceId={"" as ProviderInstanceId}
              settings={settings}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
