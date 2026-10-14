// SISO: every plan we hold, in the hover of the composer's limit rings and on the Usage page's spend panel (Shaan,
// 14 Oct: "the plans are supposed to show when I hover over the plan icon... I don't think it updates very often").
// One row per provider instance that reports limits (each Claude login, Codex), the thread's own first, with its
// 5-hour and weekly bars and resets. Data is the primary server's own provider snapshots: a turn's rate-limit events
// move them live and the server re-probes on its status timer. Opening the card re-reads them once they are older than
// STALE_MS; Refresh drops the probe cache so every login is asked again.
import type {
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerProvidersAtom, serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const STALE_MS = 2 * 60_000;

/** "2h 10m", "3d 4h", or null once past. */
function until(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "just now", "4m ago", "2h ago". */
function ago(iso: string | undefined): string {
  const m = Math.round((Date.now() - Date.parse(iso ?? "")) / 60_000);
  if (!Number.isFinite(m)) return "never";
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

function LimitBar({ label, w }: { label: string; w: ServerProviderUsageWindow | undefined }) {
  if (!w) {
    return (
      <div className="siso-plan__bar">
        <span>{label}</span>
        <span className="siso-plan__track" />
        <span className="siso-hud__muted">not reported</span>
      </div>
    );
  }
  const pct = Math.round(w.usedPercent);
  const left = until(w.resetsAt);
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
        {pct}%<span className="siso-hud__muted">{left ? ` · ${left}` : ""}</span>
      </span>
    </div>
  );
}

const reports = (p: ServerProvider) =>
  p.enabled && !!p.usageLimits && !p.usageLimits.unavailable && p.usageLimits.windows.length > 0;

export function SisoPlans(props: { instanceId?: ProviderInstanceId }) {
  const environmentId = usePrimaryEnvironmentId();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const plans = providers
    .filter(reports)
    .toSorted(
      (a, b) =>
        Number(b.instanceId === props.instanceId) - Number(a.instanceId === props.instanceId),
    );
  const oldest = plans.reduce<string | undefined>(
    (min, p) => (!min || p.usageLimits!.checkedAt < min ? p.usageLimits!.checkedAt : min),
    undefined,
  );

  // `fresh` drops each instance's probe cache (refreshModels); without it the server may answer from a probe up to
  // five minutes old.
  const refresh = useCallback(
    async (fresh: boolean) => {
      if (!environmentId) return;
      setRefreshing(true);
      try {
        await refreshProviders({ environmentId, input: fresh ? { refreshModels: true } : {} });
      } finally {
        setRefreshing(false);
      }
    },
    [environmentId, refreshProviders],
  );
  const due = !oldest || Date.now() - Date.parse(oldest) > STALE_MS;
  useEffect(() => {
    if (due) void refresh(false);
    // Once per open: the card mounts with the hover.
  }, []);

  return (
    <div className="siso-plans" data-testid="siso-plans">
      <div className="siso-hud__row">
        <b>Plans</b>
        <span className="siso-plans__checked">
          <span className="siso-hud__muted">
            {refreshing ? "Checking…" : `Updated ${ago(oldest)}`}
          </span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Refresh plans"
            disabled={refreshing || !environmentId}
            onClick={() => void refresh(true)}
          >
            <RefreshCwIcon className={refreshing ? "animate-spin" : undefined} />
          </Button>
        </span>
      </div>
      {plans.length === 0 ? (
        <div className="siso-hud__muted">
          {refreshing ? "Reading plans…" : "No plan reports its limits yet."}
        </div>
      ) : null}
      {plans.map((p) => {
        const windows = p.usageLimits!.windows;
        const mine = p.instanceId === props.instanceId;
        return (
          <div key={p.instanceId} className={`siso-plan${mine ? " is-mine" : ""}`}>
            <div className="siso-hud__row">
              <span className="siso-plan__name">{p.displayName ?? p.instanceId}</span>
              <span className="siso-hud__muted">
                {mine ? "this thread · " : ""}
                {ago(p.usageLimits!.checkedAt)}
              </span>
            </div>
            <LimitBar label="5 hours" w={windows.find((w) => w.kind === "session")} />
            <LimitBar label="Weekly" w={windows.find((w) => w.kind === "weekly")} />
          </div>
        );
      })}
    </div>
  );
}
