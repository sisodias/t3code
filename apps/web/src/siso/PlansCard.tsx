// SISO: every login we hold, in the context meter's hover (Shaan, 14 Oct: "when you hovered over the context range you
// could see our multiple plans and see what the plan usage is"). One row per Claude login with its 5-hour and weekly
// bars and resets, the thread's own login first, then Codex. Data: Agent Base's usage sampler, relayed by
// apps/server/src/siso/usageRoute.ts. Bars are Agent Base's Tokens page LimitBar (TokensSpace.tsx).
import type { ProviderDriverKind, ProviderInstanceId, UnifiedSettings } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";

type Window = { used_pct?: number | null; resets_at?: string | null; stale?: boolean } | null;
type ClaudeLogin = { login: string; profile: string; five_hour?: Window; seven_day?: Window };
type Usage = {
  claude?: ClaudeLogin[];
  codex?: { left?: number[]; reset?: string | null; budget?: number | null } | null;
};

const CACHE_MS = 60_000;
let cached: { at: number; usage: Usage | null } | null = null;
async function readUsage(): Promise<Usage | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.usage;
  try {
    const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/usage"), {
      credentials: "include",
      cache: "no-store",
    });
    const usage = res.ok ? ((await res.json()) as Usage | null) : null;
    cached = { at: Date.now(), usage };
    return usage;
  } catch {
    return null;
  }
}

const trim = (p: string) => p.replace(/\/+$/, "");
const homeOf = (settings: UnifiedSettings, id: string) =>
  (
    settings.providerInstances[id as ProviderInstanceId]?.config as
      | { homePath?: string }
      | undefined
  )?.homePath;

/** "2h 10m", "3d 4h", or null once past. */
function until(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function LimitBar({ label, w }: { label: string; w: Window }) {
  if (!w || typeof w.used_pct !== "number") {
    return (
      <div className="siso-plan__bar">
        <span>{label}</span>
        <span className="siso-plan__track" />
        <span className="siso-hud__muted">not reported</span>
      </div>
    );
  }
  const pct = Math.min(100, Math.max(0, Math.round(w.used_pct)));
  const left = until(w.resets_at);
  // The window rolled over since the last reading: the old number no longer says anything.
  if (w.resets_at && !left) {
    return (
      <div className="siso-plan__bar">
        <span>{label}</span>
        <span className="siso-plan__track" />
        <span className="siso-hud__muted">reset, no reading since</span>
      </div>
    );
  }
  return (
    <div className="siso-plan__bar">
      <span>{label}</span>
      <span className="siso-plan__track">
        <i
          className={pct >= 90 ? "is-hot" : pct >= 70 ? "is-warn" : undefined}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </span>
      <span className="tabular-nums">
        {pct}%
        <span className="siso-hud__muted">
          {left ? ` · ${left}` : ""}
          {w.stale ? " · old" : ""}
        </span>
      </span>
    </div>
  );
}

export function SisoPlans(props: {
  provider: ProviderDriverKind;
  instanceId: ProviderInstanceId;
  settings: UnifiedSettings;
}) {
  const [usage, setUsage] = useState<Usage | null | undefined>(cached?.usage);
  useEffect(() => {
    let live = true;
    void readUsage().then((u) => live && setUsage(u));
    return () => {
      live = false;
    };
  }, []);
  if (usage === undefined) return <div className="siso-hud__muted">Reading plans…</div>;
  if (usage === null)
    return <div className="siso-hud__muted">Plans unavailable (Agent Base usage)</div>;

  // Name each login after the SISO Code instance that runs it (Settings > Providers), else its folder.
  const names = new Map<string, string>();
  for (const [id, inst] of Object.entries(props.settings.providerInstances)) {
    const home = homeOf(props.settings, id);
    const name = (inst as { displayName?: string }).displayName;
    if (home && name) names.set(trim(home), name);
  }
  const mine =
    props.provider === "claudeAgent"
      ? trim(homeOf(props.settings, props.instanceId) ?? "~/.claude")
      : null;
  const isMine = (l: ClaudeLogin) =>
    mine !== null &&
    (trim(l.profile) === mine || (mine === "~/.claude" && trim(l.profile).endsWith("/.claude")));
  // The thread's own login first, then logins with a live reading, then the ones gone quiet.
  const quiet = (l: ClaudeLogin) => Number(!!l.five_hour?.stale && !!l.seven_day?.stale);
  const logins = (usage.claude ?? []).toSorted(
    (a, b) => Number(isMine(b)) - Number(isMine(a)) || quiet(a) - quiet(b),
  );
  const codexLeft = usage.codex?.left?.[0];
  const codexMine = props.provider === "codex";
  const codex =
    typeof codexLeft === "number" ? (
      <div className={`siso-plan${codexMine ? " is-mine" : ""}`}>
        <div className="siso-hud__row">
          <span className="siso-plan__name">Codex</span>
          <span className="tabular-nums">
            {Math.round(codexLeft).toLocaleString()} credits left
            <span className="siso-hud__muted">
              {codexMine ? " · this thread" : ""}
              {until(usage.codex?.reset) ? ` · ${until(usage.codex?.reset)}` : ""}
            </span>
          </span>
        </div>
      </div>
    ) : null;
  return (
    <div className="siso-plans" data-testid="siso-plans">
      <b>Plans</b>
      {codexMine ? codex : null}
      {logins.map((l) => (
        <div key={l.login} className={`siso-plan${isMine(l) ? " is-mine" : ""}`}>
          <div className="siso-hud__row">
            <span className="siso-plan__name">{names.get(trim(l.profile)) ?? l.login}</span>
            <span className="siso-hud__muted">{isMine(l) ? "this thread" : l.login}</span>
          </div>
          <LimitBar label="5 hours" w={l.five_hour ?? null} />
          <LimitBar label="Weekly" w={l.seven_day ?? null} />
        </div>
      ))}
      {codexMine ? null : codex}
    </div>
  );
}
