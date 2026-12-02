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
