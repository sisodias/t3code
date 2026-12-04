import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import {
  type LinkedMachineDot,
  type LinkedMachineIcon,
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

/** Each linked machine as a small button in the sidebar header; hovering it lists its open chats. */
export function LinkedMachineButtons({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const icons = linkedMachineIcons(useFleetMachines());
  if (icons.length === 0) return null;
  return (
    <div className="flex items-center gap-0.5" data-testid="sidebar-linked-machines">
      {icons.map((icon) => (
        <LinkedMachineButton key={icon.environmentId} icon={icon} onBackdrop={onBackdrop} />
      ))}
    </div>
  );
}

function LinkedMachineButton(props: {
  readonly icon: LinkedMachineIcon;
  readonly onBackdrop: boolean;
}) {
  const { icon } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const status =
    icon.dot === "attention"
      ? gt`waiting on you`
      : icon.dot === "working"
        ? gt`working`
        : icon.dot === "idle"
          ? gt`idle`
          : gt`not reachable`;
  const openRow = (row: LinkedSidebarRow) => {
    setOpen(false);
    void navigate({
      to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
      params: linkedThreadRouteParams({
        viaEnvironmentId: row.viaEnvironmentId,
        environmentId: row.thread.environmentId,
        threadId: row.thread.threadId,
      }),
    });
  };
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        openOnHover
        render={
          <Button
            aria-label={`${icon.label}, ${status}`}
            className={cn(
              "relative shrink-0 [-webkit-app-region:no-drag]",
              props.onBackdrop && "relative top-auto translate-y-0",
            )}
            data-linked-machine={icon.environmentId}
            size="compact"
            variant={props.onBackdrop ? "media-navigation" : "ghost"}
          />
        }
      >
        <span className="font-medium">{icon.initials}</span>
        <span aria-hidden className={cn("size-1.5 rounded-full", DOT_CLASS[icon.dot])} />
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact" width="sm">
        <PopoverTitle className="mx-1 mb-2">{icon.label}</PopoverTitle>
        {icon.rows.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">
            {icon.dot === "offline" ? gt`Not reachable right now.` : gt`No open chats.`}
          </p>
        ) : (
          <ul className="flex flex-col">
            {icon.rows.map((row) => (
              <li key={row.key}>
                <Button
                  className="w-full justify-start"
                  data-linked-thread-id={row.thread.threadId}
                  onClick={() => openRow(row)}
                  size="compact"
                  variant="ghost"
                >
                  {row.thread.pinned ? (
                    <PinIcon aria-hidden className="text-muted-foreground" />
                  ) : null}
                  <span className="min-w-0 truncate">{row.thread.title}</span>
                  {row.thread.attention !== null ? (
                    <span
                      aria-label={gt`waiting on you`}
                      className="ml-auto size-1.5 shrink-0 rounded-full bg-warning"
                      role="img"
                    />
                  ) : row.thread.activity !== "idle" ? (
                    <span
                      aria-label={gt`working`}
                      className="ml-auto size-1.5 shrink-0 rounded-full bg-success"
                      role="img"
                    />
                  ) : null}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverPopup>
    </Popover>
  );
}
