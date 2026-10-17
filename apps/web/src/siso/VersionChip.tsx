// SISO: the version chip beside the brand. It names the installed laptop build; when main is ahead it turns into
// Update, which runs siso/update.sh on the server (apps/server/src/siso/versionRoute.ts). While it runs the chip shows
// the step it is on (fetching, building, installing) and for how long; it reloads once the new build answers, then
// says "Updated" with the version it ended on, or "Update failed" with the reason. Hidden on a dev server (no TAG).
import { useCallback, useEffect, useRef, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";

type UpdateStatus = {
  state: "running" | "done" | "failed";
  phase: string;
  from: string | null;
  to: string | null;
  startedAt: number;
  at: number;
  detail: string | null;
};
type Version = {
  tag: string | null;
  sha: string | null;
  behind: number | null;
  update?: UpdateStatus | null;
};

const RECENT_MS = 15 * 60_000;
const short = (tag: string | null) => (tag ?? "").replace(/^laptop-/, "").slice(0, 7);

const readVersion = async (): Promise<Version | null> => {
  try {
    const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/version"), {
      credentials: "include",
      cache: "no-store",
    });
    return res.ok ? ((await res.json()) as Version) : null;
  } catch {
    return null;
  }
};

export function SisoVersionChip() {
  const [version, setVersion] = useState<Version | null>(null);
  // Set from the click until the server's status says running (or the POST fails).
  const [asked, setAsked] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const pull = useCallback(
    () =>
      void readVersion().then((v) => {
        if (!v) return;
        setVersion(v);
        setNow(Date.now());
      }),
    [],
  );

  // siso: agents mid-turn when Update was clicked; the next click within 15 s updates anyway
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (busy === null) return;
    const timer = window.setTimeout(() => setBusy(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [busy]);
  const update = version?.update ?? null;
  const running = asked !== null || update?.state === "running";

  useEffect(() => {
    pull();
    // Main moves a few times a day; the server caches the compare for 5 minutes. While updating, follow each step.
    const timer = window.setInterval(pull, running ? 4000 : 10 * 60_000);
    return () => window.clearInterval(timer);
  }, [pull, running]);

  useEffect(() => {
    if (update?.state === "running" || update?.state === "failed") setAsked(null);
  }, [update?.state, update?.startedAt]);

  // The server restarts at the install step; once it answers with another build than this page loaded, reload onto it.
  const loadedTag = useRef<string | null>(null);
  useEffect(() => {
    if (!version?.tag) return;
    if (loadedTag.current === null) loadedTag.current = version.tag;
    else if (version.tag !== loadedTag.current) window.location.reload();
  }, [version?.tag]);

  if (!version?.sha) return null;
  const ahead = version.behind ?? 0;
  const start = async () => {
    // siso: Shaan's click is the go-ahead. A0, HALO and ESTATE are nearly always mid-turn, so a busy gate meant
    // the update never started (17 Oct, 272 behind); the restart resumes every thread.
    const force = true;
    setBusy(null);
    setAsked(version.tag);
    try {
      const res = await fetch(
        resolvePrimaryEnvironmentHttpUrl("/api/siso/update", force ? { force: "1" } : undefined),
        { method: "POST", credentials: "include" },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; busy?: number };
        if (res.status === 409 && typeof body.busy === "number") {
          setAsked(null);
          setBusy(body.busy);
          return;
        }
        throw new Error(body.error ?? `Update failed (${res.status})`);
      }
      pull();
    } catch (e) {
      setAsked(null);
      setVersion((v) =>
        v
          ? {
              ...v,
              update: {
                state: "failed",
                phase: "starting",
                from: v.tag,
                to: null,
                startedAt: Date.now(),
                at: Date.now(),
                detail: e instanceof Error ? e.message : String(e),
              },
            }
          : v,
      );
    }
  };

  const recent = update !== null && now - update.at < RECENT_MS;
  const minutes = update ? Math.max(0, Math.round((now - update.startedAt) / 60_000)) : 0;
  const failed = recent && update?.state === "failed";
  const updated = recent && update?.state === "done" && update.to === version.tag;
  const label =
    busy !== null
      ? `${busy} agent turn${busy === 1 ? "" : "s"} running; updating restarts SISO Code and cuts ${busy === 1 ? "it" : "them"}. Click again to update anyway`
      : running
        ? `Updating · ${update?.state === "running" ? update.phase : "starting"}${minutes > 0 ? ` ${minutes}m` : ""}`
        : failed
          ? "Update failed"
          : updated && update?.from !== update?.to
            ? `Updated · ${short(version.tag)}`
            : ahead > 0
              ? `Update · ${ahead} new`
              : `v${version.sha.slice(0, 7)}`;
  const tip = running
    ? `Building main and installing it (now ${update?.phase ?? "starting"}); the page reloads onto the new build`
    : failed
      ? `${update?.detail ?? "The update stopped."} Click to try again; the log is ~/.local/state/siso-code/update.log`
      : updated && update?.from !== update?.to
        ? `Now on ${version.tag} (was ${update?.from}).${ahead > 0 ? ` Main has ${ahead} more since; click to update again.` : ""}`
        : ahead > 0
          ? `Installed ${version.tag}; main is ${ahead} commit${ahead === 1 ? "" : "s"} ahead. Click to build and install it`
          : `Installed ${version.tag}, up to date with main`;
  return (
    <div className="ml-1 flex h-7 items-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="micro"
              variant={
                failed && !running
                  ? "destructive-outline"
                  : (ahead > 0 || updated) && !running
                    ? "default"
                    : "ghost-muted"
              }
              disabled={running}
              onClick={() => (ahead > 0 || failed || busy !== null) && void start()}
              data-testid="siso-version-chip"
            />
          }
        >
          {label}
        </TooltipTrigger>
        <TooltipPopup>{tip}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
