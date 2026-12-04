import type { EnvironmentId } from "@t3tools/contracts";

import type { FleetMachine, FleetThread } from "./fleet.logic";

/** A linked machine's thread as a sidebar row: the thread, its machine and the link that reads it. */
export interface LinkedSidebarRow {
  readonly key: string;
  readonly thread: FleetThread;
  readonly machineLabel: string;
  readonly viaEnvironmentId: EnvironmentId;
}

/**
 * The threads of machines this client reaches only through a link, for the sidebar list: each
 * machine's pinned and unsettled top-level threads. Helpers, lanes and delegated children stay in
 * the Fleet view. Pinned first, then the most recently updated.
 */
export function linkedSidebarRows(machines: ReadonlyArray<FleetMachine>): LinkedSidebarRow[] {
  const rows: LinkedSidebarRow[] = [];
  for (const machine of machines) {
    if (machine.reach.kind !== "linked" || machine.state !== "ready") continue;
    for (const thread of machine.threads) {
      if (thread.parentThreadId !== null || thread.delegatedFrom !== null) continue;
      if (!thread.pinned && thread.settled) continue;
      rows.push({
        key: `${thread.environmentId}\n${thread.threadId}`,
        thread,
        machineLabel: machine.label,
        viaEnvironmentId: machine.reach.viaEnvironmentId,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      Number(b.thread.pinned) - Number(a.thread.pinned) ||
      b.thread.updatedAt.localeCompare(a.thread.updatedAt),
  );
}

export type LinkedMachineDot = "attention" | "working" | "idle" | "offline";

/** A machine this client reaches only through a link, as one icon in the sidebar's machine row. */
export interface LinkedMachineIcon {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** One or two letters for the icon: the initials of the label's first words. */
  readonly initials: string;
  readonly dot: LinkedMachineDot;
  /** Its pinned and unsettled top-level chats, shown only once the icon is opened. */
  readonly rows: ReadonlyArray<LinkedSidebarRow>;
}

const initialsOf = (label: string) =>
  label
    .replace(/['’]s\b/g, "")
    .split(/\s+/)
    .filter((word) => /^\p{L}/u.test(word))
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("") || "?";

/** Every linked machine, reachable or not, in the order its link lists it. */
export function linkedMachineIcons(machines: ReadonlyArray<FleetMachine>): LinkedMachineIcon[] {
  const rows = linkedSidebarRows(machines);
  return machines.flatMap((machine) => {
    if (machine.reach.kind !== "linked") return [];
    const own = rows.filter((row) => row.thread.environmentId === machine.environmentId);
    const live = machine.threads.filter(
      (thread) => thread.parentThreadId === null && thread.delegatedFrom === null,
    );
    const dot: LinkedMachineDot =
      machine.state !== "ready"
        ? "offline"
        : live.some((thread) => thread.attention !== null)
          ? "attention"
          : live.some((thread) => thread.activity !== "idle")
            ? "working"
            : "idle";
    return [
      {
        environmentId: machine.environmentId,
        label: machine.label,
        initials: initialsOf(machine.label),
        dot,
        rows: own,
      },
    ];
  });
}
