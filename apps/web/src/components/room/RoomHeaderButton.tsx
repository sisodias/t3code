// oxlint-disable t3code/no-untranslated-copy -- SISO fork Room control skips upstream i18n catalogs
import {
  normalizeRoomHandle,
  type ProviderInstanceId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { PlusIcon, SquareIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { roomsEnvironment } from "../../state/rooms";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function suggestHandleBase(providerLabel: string, modelSlug: string): string {
  const lower = modelSlug.toLowerCase();
  if (lower.includes("neon")) return "neon";
  if (lower.includes("astra")) return "astra";
  if (lower.includes("opus")) return "opus";
  if (lower.includes("sonnet")) return "sonnet";
  if (lower.includes("haiku")) return "haiku";
  if (lower.includes("codex")) return "codex";
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("grok")) return "grok";
  return normalizeRoomHandle(providerLabel, "advisor");
}

/** Minimal native Room button: 1-click promote or open/spawn members in native SideThreadPane tabs. */
export function RoomHeaderButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
}) {
  const { threadRef, threadTitle } = props;
  const sub = useEnvironmentQuery(
    roomsEnvironment.subscribe({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const providersByEnvironment = useEnvironmentProviders();
  const providers = (providersByEnvironment.get(threadRef.environmentId) ?? []).filter(
    (p) => p.enabled && p.models.length > 0,
  );

  const promoteThread = useAtomCommand(roomsEnvironment.promoteThread, { reportFailure: true });
  const addMember = useAtomCommand(roomsEnvironment.addMember, { reportFailure: true });
  const stopRoom = useAtomCommand(roomsEnvironment.stopRoom, { reportFailure: true });
  const [busy, setBusy] = useState(false);

  const detail = sub.data?.detail ?? null;
  const members = detail?.members ?? [];
  const workingCount = members.filter(
    (m) => m.status === "cooking" || m.status === "working",
  ).length;

  const handleTurnIntoRoom = async () => {
    setBusy(true);
    try {
      await promoteThread({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          title: `${threadTitle} · Room`,
          wakePolicy: "bench_only",
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSpawnAgent = async (input: {
    readonly instanceId: ProviderInstanceId;
    readonly providerLabel: string;
    readonly modelSlug: string;
  }) => {
    if (detail === null) return;
    setBusy(true);
    try {
      const existingThreadIds = new Set(members.map((m) => m.threadId));
      const base = suggestHandleBase(input.providerLabel, input.modelSlug);
      const result = await addMember({
        environmentId: threadRef.environmentId,
        input: {
          roomId: detail.room.id,
          handle: normalizeRoomHandle(`${base}-1`),
          modelSelection: {
            instanceId: input.instanceId,
            model: input.modelSlug,
          },
          role: "advisor",
          writeAccess: "read_only",
          letCook: false,
        },
      });
      if (result._tag === "Success") {
        const added = result.value.members.find((m) => !existingThreadIds.has(m.threadId));
        if (added) {
          useRightPanelStore.getState().openThread(threadRef, added.threadId);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStopRoom = async () => {
    if (detail === null) return;
    setBusy(true);
    try {
      await stopRoom({
        environmentId: threadRef.environmentId,
        input: { roomId: detail.room.id },
      });
    } finally {
      setBusy(false);
    }
  };

  if (detail === null) {
    return (
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void handleTurnIntoRoom()}
            className="shrink-0"
          />
        }
        label="Turn this thread into a Glass-Wall Room (@lead stays protected while advisors share live context)"
      >
        <UsersIcon className="size-3.5" />
        <span className="text-xs">Turn into room</span>
      </SharedTooltipTrigger>
    );
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            className="shrink-0"
          />
        }
      >
        <UsersIcon className="size-3.5" />
        <span className="text-xs">Room · {members.length}</span>
        {workingCount > 0 ? (
          <span
            aria-hidden
            className={cn("inline-block size-1.5 rounded-full animate-pulse bg-warning")}
          />
        ) : null}
      </MenuTrigger>

      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>Room agents</MenuGroupLabel>
          {members.map((member) => {
            const isCurrent = member.threadId === threadRef.threadId;
            const active = member.status === "cooking" || member.status === "working";
            return (
              <MenuItem
                key={member.id}
                disabled={isCurrent}
                onClick={() => {
                  if (!isCurrent) {
                    useRightPanelStore.getState().openThread(threadRef, member.threadId);
                  }
                }}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    active ? "bg-warning animate-pulse" : "bg-muted-foreground/45",
                  )}
                />
                <span className="min-w-0 flex-1 truncate">@{member.handle}</span>
                <span className="text-2xs text-muted-foreground">
                  {isCurrent
                    ? "here"
                    : member.letCook
                      ? "lead"
                      : member.writeAccess === "read_only"
                        ? "RO"
                        : "RW"}
                </span>
              </MenuItem>
            );
          })}
        </MenuGroup>

        <MenuSeparator />

        <MenuSub>
          <MenuSubTrigger>
            <PlusIcon className="size-3.5" />
            <span>Spawn agent in room</span>
          </MenuSubTrigger>
          <MenuSubPopup>
            {providers.map((provider) => {
              const providerLabel = provider.displayName ?? provider.instanceId;
              return (
                <MenuSub key={provider.instanceId}>
                  <MenuSubTrigger>{providerLabel}</MenuSubTrigger>
                  <MenuSubPopup>
                    {provider.models.map((model) => (
                      <MenuItem
                        key={model.slug}
                        onClick={() =>
                          void handleSpawnAgent({
                            instanceId: provider.instanceId,
                            providerLabel,
                            modelSlug: model.slug,
                          })
                        }
                      >
                        {model.name || model.slug}
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              );
            })}
          </MenuSubPopup>
        </MenuSub>

        {workingCount > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => void handleStopRoom()}>
              <SquareIcon className="size-3.5" />
              <span>Stop room ({workingCount})</span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
