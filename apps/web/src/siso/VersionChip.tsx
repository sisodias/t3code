// SISO: the version chip beside the brand. It names the installed laptop build; when main is ahead it turns into
// Update, which runs siso/update.sh on the server (apps/server/src/siso/versionRoute.ts) and reloads once the new
// build answers. Hidden on a dev server (no installed TAG).
import { useEffect, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";

type Version = { tag: string | null; sha: string | null; behind: number | null };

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
  const [phase, setPhase] = useState<"idle" | "updating" | "failed">("idle");
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    const pull = () => void readVersion().then((v) => live && v && setVersion(v));
    pull();
    // Main moves a few times a day; the server caches the compare for 5 minutes.
    const timer = window.setInterval(pull, 10 * 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (phase !== "updating" || !version?.tag) return;
    // The server restarts mid-way; reload once it answers with another build (a build takes a few minutes).
    const from = version.tag;
    const started = Date.now();
    const timer = window.setInterval(() => {
      void readVersion().then((v) => {
        if (v?.tag && v.tag !== from) window.location.reload();
        else if (Date.now() - started > 20 * 60_000) {
          setPhase("failed");
          setError("No new build after 20 minutes; see ~/.local/state/siso-code/update.log");
        }
      });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [phase, version?.tag]);

  if (!version?.sha) return null;
  const ahead = version.behind ?? 0;
  const update = async () => {
    setPhase("updating");
    try {
      const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/update"), {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Update failed (${res.status})`);
      }
    } catch (e) {
      setPhase("failed");
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const label =
    phase === "updating"
      ? "Updating…"
      : ahead > 0
        ? `Update · ${ahead} new`
        : `v${version.sha.slice(0, 7)}`;
  const tip =
    phase === "failed"
      ? error
      : phase === "updating"
        ? "Building main and installing it; the page reloads when it is ready"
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
              variant={ahead > 0 && phase !== "updating" ? "default" : "ghost-muted"}
              disabled={phase === "updating"}
              onClick={() => ahead > 0 && void update()}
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
