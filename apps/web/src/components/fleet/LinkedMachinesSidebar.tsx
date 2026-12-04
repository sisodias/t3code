import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import {
  type LinkedMachineDot,
  type LinkedSidebarRow,
  linkedMachineIcons,
} from "./linkedSidebar.logic";
import { useFleetMachines } from "./useFleet";

const DOT_CLASS: Record<LinkedMachineDot, string> = {
  attention: "bg-warning",
  working: "bg-success",
  idle: "bg-muted-foreground/40",
  offline: "border border-muted-foreground/50 bg-transparent",
};

/** Linked machines as one row of icons; a machine's chats show only while its icon is open. */
export function LinkedMachinesSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const icons = linkedMachineIcons(useFleetMachines());
  const [openId, setOpenId] = useState<EnvironmentId | null>(null);
  if (icons.length === 0) return null;
  const opened = icons.find((icon) => icon.environmentId === openId) ?? null;
  const dotLabel = (dot: LinkedMachineDot) =>
    dot === "attention"
      ? gt`waiting on you`
      : dot === "working"
        ? gt`working`
        : dot === "idle"
          ? gt`idle`
          : gt`not reachable`;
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
      <div className="flex items-center gap-1 px-1" role="toolbar" aria-label={gt`Other machines`}>
        {icons.map((icon) => {
          const isOpen = icon.environmentId === openId;
          const button = (
            <button
              type="button"
              aria-expanded={isOpen}
              aria-label={`${icon.label}, ${dotLabel(icon.dot)}`}
              onClick={() => setOpenId(isOpen ? null : icon.environmentId)}
              className={cn(
                "relative flex size-7 shrink-0 items-center justify-center rounded-md border text-2xs font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                isOpen
                  ? "border-border bg-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              data-linked-machine={icon.environmentId}
            >
              {icon.initials}
              <span
                aria-hidden
                className={cn(
                  "absolute right-0.5 bottom-0.5 size-1.5 rounded-full",
                  DOT_CLASS[icon.dot],
                )}
              />
            </button>
          );
          return (
            <SharedTooltipTrigger
              key={icon.environmentId}
              render={button}
              label={`${icon.label} · ${dotLabel(icon.dot)}`}
            />
          );
        })}
      </div>
      {opened === null ? null : (
        <div className="mt-1 rounded-md border border-border px-1 py-1">
          <p className="truncate px-1 pb-0.5 text-2xs font-medium text-muted-foreground">
            {opened.label}
          </p>
          {opened.rows.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">
              {opened.dot === "offline" ? gt`Not reachable right now.` : gt`No open chats.`}
            </p>
          ) : (
            <ul className="flex flex-col">
              {opened.rows.map((row) => (
                <li key={row.key}>
                  <button
                    type="button"
                    onClick={() => open(row)}
                    className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-left text-sm outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    data-linked-thread-id={row.thread.threadId}
                  >
                    {row.thread.pinned ? (
                      <PinIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                    ) : null}
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        row.thread.attention !== null
                          ? "bg-warning"
                          : row.thread.activity === "idle"
                            ? "bg-muted-foreground/30"
                            : "bg-success",
                      )}
                    />
                    <span className="min-w-0 truncate">{row.thread.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
