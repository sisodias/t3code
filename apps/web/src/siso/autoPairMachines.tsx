import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectPairing } from "../connection/onboarding";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { useAtomCommand } from "../state/use-atom-command";
import { toastManager } from "../components/ui/toast";

type Machine = { name: string; label: string; url: string; environmentId?: string };

/** SISO: pairs this client with every machine in the server's machines.json (apps/server/src/siso/machinesRoute.ts),
 * so a machine an agent adds shows up in the desktop app, Agent Base and any browser without a pasted link. A machine
 * already in this client's catalog, enabled or not, is left alone; one without a known environment id is skipped,
 * since it could not be told apart from a fresh pairing on every load. */
export function SisoAutoPairMachines() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const pair = useAtomCommand(connectPairing, { reportFailure: false });
  const started = useRef(false);
  useEffect(() => {
    if (!catalog.isReady || started.current) return;
    started.current = true;
    const known = new Set<string>(catalog.entries.keys());
    void (async () => {
      const listed = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/machines"), {
        credentials: "include",
        cache: "no-store",
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ machines?: Machine[] }>) : null))
        .catch(() => null);
      for (const machine of listed?.machines ?? []) {
        if (!machine.environmentId || known.has(machine.environmentId)) continue;
        const minted = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/siso/machines/pair"), {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: machine.name }),
        })
          .then((r) => (r.ok ? (r.json() as Promise<{ host: string; pairingCode: string }>) : null))
          .catch(() => null);
        const result = minted
          ? await pair({
              host: minted.host,
              pairingCode: minted.pairingCode,
              expectedEnvironmentId: machine.environmentId as EnvironmentId,
            })
          : null;
        if (result?._tag === "Success" || (result && isAtomCommandInterrupted(result))) continue;
        const error = result ? squashAtomCommandFailure(result) : null;
        toastManager.add({
          type: "error",
          title: `Could not connect ${machine.label}`,
          description:
            error instanceof Error ? error.message : `${machine.url} did not issue a pairing code.`,
        });
      }
    })();
  }, [catalog, pair]);
  return null;
}
