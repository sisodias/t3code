import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectId } from "@t3tools/contracts";

/** SISO's fleet file, read from the server's machine. */
export const FLEET_FILE_PATH = "~/Projects/siso-os/factory/fleet.json";

export interface HouseLead {
  readonly name: string;
  readonly threadId: string | null;
  /** The lead's task record, a `~/` path on the server's machine. */
  readonly record: string | null;
}

export interface HouseFleet {
  /** Project title to house name, for projects whose title is not the house's own name. */
  readonly projectHouse: ReadonlyMap<string, string>;
  /** The standing owner thread of each house. */
  readonly ownerThreadByHouse: ReadonlyMap<string, string>;
  readonly leads: ReadonlyArray<HouseLead & { readonly house: string }>;
}

const EMPTY_HOUSE_FLEET: HouseFleet = {
  projectHouse: new Map(),
  ownerThreadByHouse: new Map(),
  leads: [],
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** Reads what the board needs from fleet.json, skipping anything malformed. */
export function parseHouseFleet(contents: string | null): HouseFleet {
  if (contents === null) return EMPTY_HOUSE_FLEET;
  let root: Record<string, unknown>;
  try {
    root = record(JSON.parse(contents));
  } catch {
    return EMPTY_HOUSE_FLEET;
  }
  const projectHouse = new Map<string, string>();
  for (const [title, house] of Object.entries(record(root.project_house))) {
    const name = text(house);
    if (name !== null) projectHouse.set(title, name);
  }
  const ownerThreadByHouse = new Map<string, string>();
  for (const owner of list(root.owners)) {
    const house = text(record(owner).house);
    const thread = text(record(owner).thread);
    if (house !== null && thread !== null && !ownerThreadByHouse.has(house)) {
      ownerThreadByHouse.set(house, thread);
    }
  }
  const leads = list(root.leads).flatMap((entry) => {
    const lead = record(entry);
    const house = text(lead.house);
    const name = text(lead.name);
    if (house === null || name === null) return [];
    return [{ house, name, threadId: text(lead.thread), record: text(lead.record) }];
  });
  return { projectHouse, ownerThreadByHouse, leads };
}

export const houseOfProject = (fleet: HouseFleet, projectTitle: string): string =>
  fleet.projectHouse.get(projectTitle) ?? projectTitle;

/** The house's standing owner when it is a lead, else the house's first lead. */
export function resolveHouseLead(fleet: HouseFleet, house: string): HouseLead | null {
  const leads = fleet.leads.filter((lead) => lead.house === house);
  const ownerThread = fleet.ownerThreadByHouse.get(house) ?? null;
  const lead = leads.find((entry) => entry.threadId === ownerThread) ?? leads[0];
  if (lead !== undefined) return lead;
  return ownerThread === null ? null : { name: house, threadId: ownerThread, record: null };
}

/**
 * Every thread an agent of the house runs: those in the house's projects, and the lead's own
 * thread and the threads under it wherever they sit.
 */
export function selectHouseThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectIds: ReadonlySet<ProjectId>;
  readonly leadThreadId: string | null;
}): ReadonlyArray<EnvironmentThreadShell> {
  const parentById = new Map(
    input.threads.map((thread) => [thread.id as string, thread.lineage.parentThreadId]),
  );
  const underLead = (thread: EnvironmentThreadShell): boolean => {
    if (input.leadThreadId === null) return false;
    const seen = new Set<string>();
    let current: string | null = thread.id;
    while (current !== null && !seen.has(current)) {
      if (current === input.leadThreadId) return true;
      seen.add(current);
      current = parentById.get(current) ?? null;
    }
    return false;
  };
  return input.threads.filter(
    (thread) => input.projectIds.has(thread.projectId) || underLead(thread),
  );
}
