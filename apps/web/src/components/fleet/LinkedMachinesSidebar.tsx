import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PinIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { type LinkedSidebarRow, linkedSidebarRows } from "./linkedSidebar.logic";
import { useFleetMachines } from "./useFleet";

/** Pinned and unsettled chats of linked machines, beside this machine's own in the sidebar. */
export function LinkedMachinesSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const rows = linkedSidebarRows(useFleetMachines());
  if (rows.length === 0) return null;
  const open = (row: LinkedSidebarRow) =>
    void navigate({
      to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
      params: linkedThreadRouteParams({
        viaEnvironmentId: row.viaEnvironmentId,
        environmentId: row.thread.environmentId,
        threadId: row.thread.threadId,
      }),
    });
  return (
    <section className="px-2 pb-2" data-testid="sidebar-linked-machines">
      <h3 className="px-2 pb-1 text-2xs font-medium text-muted-foreground uppercase">
        {gt`Other machines`}
      </h3>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li key={row.key}>
            <button
              type="button"
              onClick={() => open(row)}
              className="flex w-full min-w-0 flex-col rounded-md px-2 py-1 text-left hover:bg-accent"
              data-linked-thread-id={row.thread.threadId}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                {row.thread.pinned ? (
                  <PinIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                ) : null}
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    row.thread.attention !== null
                      ? "bg-amber-500"
                      : row.thread.activity === "idle"
                        ? "bg-muted-foreground/30"
                        : "bg-emerald-500",
                  )}
                />
                <span className="min-w-0 truncate">{row.thread.title}</span>
              </span>
              <span className="min-w-0 truncate pl-3 text-2xs text-muted-foreground">
                {row.machineLabel}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
