import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ProjectId } from "@t3tools/contracts";

import type { FleetThread } from "../fleet/fleet.logic";

/** SISO's fleet file, read from the server's machine. */
export const FLEET_FILE_PATH = "~/Projects/siso-os/factory/fleet.json";

export interface HouseLead {
  readonly name: string;
  readonly threadId: string | null;
  /** The lead's task record, a `~/` path on the server's machine. */
  readonly record: string | null;
  /** The lead's team table, the memory file named like `TEAM.md`. */
  readonly team: string | null;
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
    const team =
      list(lead.memory).flatMap((path) => {
        const value = text(path);
        return value !== null && /team\.md$/i.test(value) ? [value] : [];
      })[0] ?? null;
    return [{ house, name, threadId: text(lead.thread), record: text(lead.record), team }];
  });
  return { projectHouse, ownerThreadByHouse, leads };
}

export const houseOfProject = (fleet: HouseFleet, projectTitle: string): string =>
  fleet.projectHouse.get(projectTitle) ?? projectTitle;

/** Every lead of the house, its standing owner first; the owner alone when no lead names it. */
export function houseLeads(fleet: HouseFleet, house: string): ReadonlyArray<HouseLead> {
  const ownerThread = fleet.ownerThreadByHouse.get(house) ?? null;
  const leads = fleet.leads
    .filter((lead) => lead.house === house)
    .toSorted(
      (left, right) =>
        Number(right.threadId === ownerThread) - Number(left.threadId === ownerThread),
    )
    .map(({ name, threadId, record, team }) => ({ name, threadId, record, team }));
  if (leads.length > 0 || ownerThread === null) return leads;
  return [{ name: house, threadId: ownerThread, record: null, team: null }];
}

/**
 * Every thread an agent of the house runs: those in the house's projects, and each lead's own
 * thread and the threads under it wherever they sit.
 */
export function selectHouseThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectIds: ReadonlySet<ProjectId>;
  readonly leadThreadIds: ReadonlySet<string>;
}): ReadonlyArray<EnvironmentThreadShell> {
  const parentById = new Map(
    input.threads.map((thread) => [thread.id as string, thread.lineage.parentThreadId]),
  );
  const underLead = (thread: EnvironmentThreadShell): boolean => {
    const seen = new Set<string>();
    let current: string | null = thread.id;
    while (current !== null && !seen.has(current)) {
      if (input.leadThreadIds.has(current)) return true;
      seen.add(current);
      current = parentById.get(current) ?? null;
    }
    return false;
  };
  return input.threads.filter(
    (thread) => input.projectIds.has(thread.projectId) || underLead(thread),
  );
}

/** How far back the board reaches for agents that are no longer working. */
export const HOUSE_RECENT_MS = 24 * 60 * 60 * 1000;

/**
 * The agents worth drawing: the leads, anything under way, waiting or pinned, anything that moved
 * since `sinceMs`, and the threads above those so each still hangs under its lead.
 */
export function recentHouseThreads(
  threads: ReadonlyArray<FleetThread>,
  input: { readonly leadThreadIds: ReadonlySet<string>; readonly sinceMs: number },
): ReadonlyArray<FleetThread> {
  const byId = new Map(threads.map((thread) => [thread.threadId as string, thread]));
  const parentOf = (thread: FleetThread): FleetThread | undefined =>
    (thread.parentThreadId === null ? undefined : byId.get(thread.parentThreadId)) ??
    (thread.delegatedFrom === null ? undefined : byId.get(thread.delegatedFrom.threadId));
  const kept = new Set<string>();
  for (const thread of threads) {
    const recent =
      input.leadThreadIds.has(thread.threadId) ||
      thread.attention !== null ||
      thread.activity !== "idle" ||
      thread.pinned ||
      Date.parse(thread.updatedAt) >= input.sinceMs;
    let current: FleetThread | undefined = recent ? thread : undefined;
    while (current !== undefined && !kept.has(current.threadId)) {
      kept.add(current.threadId);
      current = parentOf(current);
    }
  }
  return threads.filter((thread) => kept.has(thread.threadId));
}

export interface OpenRecordRows {
  /** The record's first task table cut to its open rows, as Markdown, with an Age column when it has Updated. */
  readonly markdown: string;
  readonly open: number;
  readonly total: number;
  /** Open rows still "doing" that nobody has updated for `RECORD_STALL_MS`. */
  readonly stalled: number;
}

/** A "doing" row untouched this long is a stall. */
const RECORD_STALL_MS = 2 * 60 * 60 * 1000;

const CLOSED_STATUS = /^(done|dropped|cancel+ed|retired|merged|shipped)\b/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const unmarked = (cell: string) => cell.replace(/^[*_~`\s]+/, "");
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** An Updated cell such as "3 Dec 20:36Z", in the year that puts it closest before `nowMs`. */
function parseRecordTime(cell: string, nowMs: number): number | null {
  const match = /^(\d{1,2}) ([a-z]{3})[a-z]* (\d{1,2}):(\d{2})/i.exec(unmarked(cell));
  if (match === null) return null;
  const month = MONTHS.indexOf(match[2]!.toLowerCase());
  if (month === -1) return null;
  const year = new Date(nowMs).getUTCFullYear();
  const at = (y: number) =>
    Date.UTC(y, month, Number(match[1]), Number(match[3]), Number(match[4]));
  // A cell a little ahead of the clock is skew; one far ahead is from last year.
  return at(year) - nowMs > 24 * 60 * 60 * 1000 ? at(year - 1) : at(year);
}

const formatAge = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
};

/**
 * The rows of a record's first table with a Status column whose status is not closed, each with
 * its age from the Updated column; a "doing" row past `RECORD_STALL_MS` carries `stalledLabel`.
 */
export function openRecordRows(
  markdown: string,
  input: { readonly nowMs: number; readonly stalledLabel: string },
): OpenRecordRows | null {
  const lines = markdown.split("\n");
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const header = lines[index]!;
    if (!header.trim().startsWith("|") || !/^\s*\|[\s:|-]+\|?\s*$/.test(lines[index + 1]!)) {
      continue;
    }
    const names = cells(header).map((cell) => cell.toLowerCase());
    const status = names.indexOf("status");
    if (status === -1) continue;
    const updated = names.indexOf("updated");
    const rows: Array<string> = [];
    for (let row = index + 2; row < lines.length && lines[row]!.trim().startsWith("|"); row += 1) {
      rows.push(lines[row]!);
    }
    const open = rows.filter((row) => !CLOSED_STATUS.test(unmarked(cells(row)[status] ?? "")));
    if (updated === -1) {
      return {
        markdown: [header, lines[index + 1]!, ...open].join("\n"),
        open: open.length,
        total: rows.length,
        stalled: 0,
      };
    }
    let stalled = 0;
    const aged = open.map((row) => {
      const row_cells = cells(row);
      const at = parseRecordTime(row_cells[updated] ?? "", input.nowMs);
      if (at === null) return `| ${row_cells.join(" | ")} | |`;
      const age = input.nowMs - at;
      const stall = /^doing\b/i.test(unmarked(row_cells[status] ?? "")) && age >= RECORD_STALL_MS;
      if (stall) stalled += 1;
      const cell = stall ? `**${input.stalledLabel} ${formatAge(age)}**` : formatAge(age);
      return `| ${row_cells.join(" | ")} | ${cell} |`;
    });
    return {
      markdown: [
        `${header.trim().replace(/\s*\|$/, "")} | Age |`,
        `${lines[index + 1]!.trim().replace(/\s*\|$/, "")}|---|`,
        ...aged,
      ].join("\n"),
      open: open.length,
      total: rows.length,
      stalled,
    };
  }
  return null;
}

export interface TeamMember {
  readonly persona: string | null;
  readonly domain: string;
}

const tableCells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/**
 * A house's team table (Persona | Domain | Thread | ...) by thread id. A persona in brackets,
 * such as "(lead)", is a role rather than a name.
 */
export function parseTeamTable(markdown: string | null): ReadonlyMap<string, TeamMember> {
  const members = new Map<string, TeamMember>();
  if (markdown === null) return members;
  const lines = markdown.split("\n").filter((line) => line.trim().startsWith("|"));
  const header =
    lines[0] === undefined ? [] : tableCells(lines[0]).map((cell) => cell.toLowerCase());
  const persona = header.indexOf("persona");
  const domain = header.indexOf("domain");
  const thread = header.indexOf("thread");
  if (persona < 0 || domain < 0 || thread < 0) return members;
  for (const line of lines.slice(1)) {
    const cells = tableCells(line);
    const threadId = cells[thread]?.replaceAll("`", "") ?? "";
    if (threadId === "" || /^[-:]+$/.test(threadId) || threadId.startsWith("(")) continue;
    const name = cells[persona] ?? "";
    members.set(threadId, {
      persona: name === "" || name.startsWith("(") ? null : name,
      domain: cells[domain] ?? "",
    });
  }
  return members;
}
