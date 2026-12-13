// oxlint-disable effecttsgo/node-builtin-import -- dedicated rooms.sqlite store uses node:sqlite DatabaseSync to stay isolated from upstream statev2.sqlite migrations
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  Room,
  RoomEntry,
  RoomEntryId,
  RoomEntryKind,
  RoomHandle,
  RoomId,
  RoomMember,
  RoomMemberId,
  RoomMemberRole,
  RoomServiceError,
  RoomVisibility,
  RoomWakePolicy,
  RoomWriteAccess,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const ROOMS_DB_FILENAME = "rooms.sqlite";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  lead_member_id TEXT NOT NULL,
  whiteboard TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  wake_policy TEXT NOT NULL DEFAULT 'human_only',
  hop_budget INTEGER NOT NULL DEFAULT 0,
  hops_used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_rooms_project ON rooms(project_id, archived_at, updated_at DESC);

CREATE TABLE IF NOT EXISTS room_members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  groups_json TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT 'advisor',
  role_prompt TEXT NOT NULL DEFAULT '',
  environment_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  write_access TEXT NOT NULL DEFAULT 'read_only',
  let_cook INTEGER NOT NULL DEFAULT 0,
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(room_id, handle),
  UNIQUE(room_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_room_members_thread ON room_members(thread_id);
CREATE INDEX IF NOT EXISTS idx_room_members_room ON room_members(room_id, created_at ASC);

CREATE TABLE IF NOT EXISTS room_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  from_handle TEXT NOT NULL,
  to_handles_json TEXT NOT NULL DEFAULT '[]',
  woken_handles_json TEXT NOT NULL DEFAULT '[]',
  proposed_wake_handles_json TEXT NOT NULL DEFAULT '[]',
  proposal_approved_at TEXT,
  visibility TEXT NOT NULL DEFAULT 'room',
  fanout_cluster_id TEXT,
  source_thread_id TEXT,
  source_run_id TEXT,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_room_entries_room_seq ON room_entries(room_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_room_entries_source_run ON room_entries(room_id, source_thread_id, source_run_id);
`;

interface RoomRow {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly lead_member_id: string;
  readonly whiteboard: string;
  readonly rules: string;
  readonly wake_policy: string;
  readonly hop_budget: number;
  readonly hops_used: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface RoomMemberRow {
  readonly id: string;
  readonly room_id: string;
  readonly handle: string;
  readonly groups_json: string;
  readonly role: string;
  readonly role_prompt: string;
  readonly environment_id: string;
  readonly thread_id: string;
  readonly write_access: string;
  readonly let_cook: number;
  readonly last_seen_seq: number;
  readonly created_at: string;
}

interface RoomEntryRow {
  readonly seq: number;
  readonly id: string;
  readonly room_id: string;
  readonly kind: string;
  readonly from_handle: string;
  readonly to_handles_json: string;
  readonly woken_handles_json: string;
  readonly proposed_wake_handles_json: string;
  readonly proposal_approved_at: string | null;
  readonly visibility: string;
  readonly fanout_cluster_id: string | null;
  readonly source_thread_id: string | null;
  readonly source_run_id: string | null;
  readonly text: string;
  readonly created_at: string;
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function mapRoom(row: RoomRow): Room {
  return {
    id: row.id as RoomId,
    projectId: row.project_id as ProjectId,
    title: row.title,
    leadMemberId: row.lead_member_id as RoomMemberId,
    whiteboard: row.whiteboard,
    rules: row.rules,
    wakePolicy: row.wake_policy as RoomWakePolicy,
    hopBudgetPerHumanTurn: row.hop_budget,
    hopsUsedSinceHuman: row.hops_used,
    createdAt: row.created_at as IsoDateTime,
    updatedAt: row.updated_at as IsoDateTime,
    archivedAt: row.archived_at === null ? null : (row.archived_at as IsoDateTime),
  };
}

function mapMember(row: RoomMemberRow): RoomMember {
  return {
    id: row.id as RoomMemberId,
    roomId: row.room_id as RoomId,
    handle: row.handle as RoomHandle,
    groups: parseStringArray(row.groups_json) as RoomHandle[],
    role: row.role as RoomMemberRole,
    rolePrompt: row.role_prompt,
    environmentId: row.environment_id as EnvironmentId,
    threadId: row.thread_id as ThreadId,
    writeAccess: row.write_access as RoomWriteAccess,
    letCook: row.let_cook !== 0,
    lastSeenRoomSeq: row.last_seen_seq,
    createdAt: row.created_at as IsoDateTime,
  };
}

function mapEntry(row: RoomEntryRow): RoomEntry {
  return {
    seq: row.seq,
    id: row.id as RoomEntryId,
    roomId: row.room_id as RoomId,
    kind: row.kind as RoomEntryKind,
    fromHandle: row.from_handle,
    toHandles: parseStringArray(row.to_handles_json),
    wokenHandles: parseStringArray(row.woken_handles_json),
    proposedWakeHandles: parseStringArray(row.proposed_wake_handles_json),
    proposalApprovedAt:
      row.proposal_approved_at === null ? null : (row.proposal_approved_at as IsoDateTime),
    visibility: row.visibility as RoomVisibility,
    fanoutClusterId: row.fanout_cluster_id,
    sourceThreadId: row.source_thread_id === null ? null : (row.source_thread_id as ThreadId),
    sourceRunId: row.source_run_id === null ? null : (row.source_run_id as RunId),
    text: row.text,
    createdAt: row.created_at as IsoDateTime,
  };
}

function toStorageError(operation: string, cause: unknown): RoomServiceError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (detail.includes("UNIQUE constraint failed")) {
    return new RoomServiceError({
      code: "conflict",
      message: `${operation}: ${detail}`,
    });
  }
  return new RoomServiceError({
    code: "storage_error",
    message: `${operation}: ${detail}`,
  });
}

export interface CreateRoomRecordInput {
  readonly id?: RoomId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly whiteboard: string;
  readonly rules: string;
  readonly wakePolicy: RoomWakePolicy;
  readonly hopBudgetPerHumanTurn: number;
  readonly leadMember: {
    readonly id?: RoomMemberId;
    readonly handle: RoomHandle;
    readonly groups: ReadonlyArray<RoomHandle>;
    readonly rolePrompt: string;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly writeAccess: RoomWriteAccess;
    readonly letCook: boolean;
  };
  readonly now: IsoDateTime;
}

export interface AddMemberRecordInput {
  readonly id?: RoomMemberId;
  readonly roomId: RoomId;
  readonly handle: RoomHandle;
  readonly groups: ReadonlyArray<RoomHandle>;
  readonly role: RoomMemberRole;
  readonly rolePrompt: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly writeAccess: RoomWriteAccess;
  readonly letCook: boolean;
  readonly lastSeenRoomSeq: number;
  readonly now: IsoDateTime;
}

export interface AppendRoomEntryInput {
  readonly id?: RoomEntryId;
  readonly roomId: RoomId;
  readonly kind: RoomEntryKind;
  readonly fromHandle: string;
  readonly toHandles: ReadonlyArray<string>;
  readonly wokenHandles: ReadonlyArray<string>;
  readonly proposedWakeHandles?: ReadonlyArray<string>;
  readonly visibility: RoomVisibility;
  readonly fanoutClusterId?: string | null;
  readonly sourceThreadId?: ThreadId | null;
  readonly sourceRunId?: RunId | null;
  readonly text: string;
  readonly now: IsoDateTime;
}

export interface RoomStoreShape {
  readonly createRoomWithLead: (
    input: CreateRoomRecordInput,
  ) => Effect.Effect<{ readonly room: Room; readonly lead: RoomMember }, RoomServiceError>;
  readonly listRooms: (input?: {
    readonly projectId?: ProjectId | undefined;
    readonly includeArchived?: boolean | undefined;
  }) => Effect.Effect<ReadonlyArray<Room>, RoomServiceError>;
  readonly getRoom: (roomId: RoomId) => Effect.Effect<Room | null, RoomServiceError>;
  readonly findRoomByMemberThread: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly room: Room; readonly member: RoomMember } | null, RoomServiceError>;
  readonly listMembers: (
    roomId: RoomId,
  ) => Effect.Effect<ReadonlyArray<RoomMember>, RoomServiceError>;
  readonly addMember: (input: AddMemberRecordInput) => Effect.Effect<RoomMember, RoomServiceError>;
  readonly updateMember: (input: {
    readonly roomId: RoomId;
    readonly memberId: RoomMemberId;
    readonly handle?: RoomHandle | undefined;
    readonly role?: RoomMemberRole | undefined;
    readonly groups?: ReadonlyArray<RoomHandle> | undefined;
    readonly rolePrompt?: string | undefined;
    readonly writeAccess?: RoomWriteAccess | undefined;
    readonly letCook?: boolean | undefined;
    readonly now: IsoDateTime;
  }) => Effect.Effect<RoomMember, RoomServiceError>;
  readonly removeMember: (input: {
    readonly roomId: RoomId;
    readonly memberId: RoomMemberId;
    readonly now: IsoDateTime;
  }) => Effect.Effect<void, RoomServiceError>;
  readonly updateRoom: (input: {
    readonly roomId: RoomId;
    readonly title?: string | undefined;
    readonly whiteboard?: string | undefined;
    readonly rules?: string | undefined;
    readonly wakePolicy?: RoomWakePolicy | undefined;
    readonly hopBudgetPerHumanTurn?: number | undefined;
    readonly hopsUsedSinceHuman?: number | undefined;
    readonly archivedAt?: IsoDateTime | null | undefined;
    readonly now: IsoDateTime;
  }) => Effect.Effect<Room, RoomServiceError>;
  readonly appendEntry: (input: AppendRoomEntryInput) => Effect.Effect<RoomEntry, RoomServiceError>;
  readonly listEntries: (input: {
    readonly roomId: RoomId;
    readonly afterSeq?: number | undefined;
    readonly limit?: number | undefined;
  }) => Effect.Effect<ReadonlyArray<RoomEntry>, RoomServiceError>;
  readonly getEntry: (
    roomId: RoomId,
    entryId: RoomEntryId,
  ) => Effect.Effect<RoomEntry | null, RoomServiceError>;
  readonly markProposalApproved: (input: {
    readonly roomId: RoomId;
    readonly entryId: RoomEntryId;
    readonly wokenHandles: ReadonlyArray<string>;
    readonly now: IsoDateTime;
  }) => Effect.Effect<RoomEntry, RoomServiceError>;
  readonly getLatestSeq: (roomId: RoomId) => Effect.Effect<number, RoomServiceError>;
  readonly countUnreadForMember: (input: {
    readonly roomId: RoomId;
    readonly memberHandle: string;
    readonly afterSeq: number;
  }) => Effect.Effect<number, RoomServiceError>;
  readonly advanceMemberCursor: (input: {
    readonly roomId: RoomId;
    readonly memberId: RoomMemberId;
    readonly seq: number;
  }) => Effect.Effect<void, RoomServiceError>;
  readonly hasEntryForSourceRun: (input: {
    readonly roomId: RoomId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<boolean, RoomServiceError>;
  readonly incrementHopsUsed: (input: {
    readonly roomId: RoomId;
    readonly delta: number;
    readonly now: IsoDateTime;
  }) => Effect.Effect<Room, RoomServiceError>;
}

export class RoomStore extends Context.Service<RoomStore, RoomStoreShape>()("t3/room/RoomStore") {}

export function makeRoomStoreFromDatabase(db: NodeSqlite.DatabaseSync): RoomStoreShape {
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  } catch {
    // `:memory:` does not support WAL; safe to ignore.
  }
  db.exec(SCHEMA_SQL);

  const isRoomServiceError = Schema.is(RoomServiceError);
  const runSync = <A>(operation: string, fn: () => A): Effect.Effect<A, RoomServiceError> =>
    Effect.try({
      try: fn,
      catch: (cause) => (isRoomServiceError(cause) ? cause : toStorageError(operation, cause)),
    });

  return {
    createRoomWithLead: (input) =>
      runSync("createRoomWithLead", () => {
        const roomId = input.id ?? (`room_${NodeCrypto.randomUUID()}` as RoomId);
        const leadId = input.leadMember.id ?? (`rmem_${NodeCrypto.randomUUID()}` as RoomMemberId);
        db.exec("BEGIN");
        try {
          db.prepare(
            `INSERT INTO rooms (
              id, project_id, title, lead_member_id, whiteboard, rules,
              wake_policy, hop_budget, hops_used, created_at, updated_at, archived_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
          ).run(
            roomId,
            input.projectId,
            input.title,
            leadId,
            input.whiteboard,
            input.rules,
            input.wakePolicy,
            input.hopBudgetPerHumanTurn,
            input.now,
            input.now,
          );
          db.prepare(
            `INSERT INTO room_members (
              id, room_id, handle, groups_json, role, role_prompt,
              environment_id, thread_id, write_access, let_cook, last_seen_seq, created_at
            ) VALUES (?, ?, ?, ?, 'lead', ?, ?, ?, ?, ?, 0, ?)`,
          ).run(
            leadId,
            roomId,
            input.leadMember.handle,
            JSON.stringify(input.leadMember.groups),
            input.leadMember.rolePrompt,
            input.leadMember.environmentId,
            input.leadMember.threadId,
            input.leadMember.writeAccess,
            input.leadMember.letCook ? 1 : 0,
            input.now,
          );
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        const roomRow = db
          .prepare("SELECT * FROM rooms WHERE id = ?")
          .get(roomId) as unknown as RoomRow;
        const memberRow = db
          .prepare("SELECT * FROM room_members WHERE id = ?")
          .get(leadId) as unknown as RoomMemberRow;
        return { room: mapRoom(roomRow), lead: mapMember(memberRow) };
      }),

    listRooms: (input) =>
      runSync("listRooms", () => {
        const clauses: string[] = [];
        const params: Array<string> = [];
        if (input?.projectId !== undefined) {
          clauses.push("project_id = ?");
          params.push(input.projectId);
        }
        if (input?.includeArchived !== true) {
          clauses.push("archived_at IS NULL");
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
        const rows = db
          .prepare(`SELECT * FROM rooms ${where} ORDER BY updated_at DESC`)
          .all(...params) as unknown as RoomRow[];
        return rows.map(mapRoom);
      }),

    getRoom: (roomId) =>
      runSync("getRoom", () => {
        const row = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId) as
          | RoomRow
          | undefined;
        return row === undefined ? null : mapRoom(row);
      }),

    findRoomByMemberThread: (threadId) =>
      runSync("findRoomByMemberThread", () => {
        const row = db
          .prepare(
            `SELECT m.*, r.archived_at AS room_archived_at
             FROM room_members m
             JOIN rooms r ON r.id = m.room_id
             WHERE m.thread_id = ? AND r.archived_at IS NULL
             ORDER BY r.updated_at DESC
             LIMIT 1`,
          )
          .get(threadId) as unknown as RoomMemberRow | undefined;
        if (row === undefined) return null;
        const roomRow = db
          .prepare("SELECT * FROM rooms WHERE id = ?")
          .get(row.room_id) as unknown as RoomRow | undefined;
        if (roomRow === undefined) return null;
        return { room: mapRoom(roomRow), member: mapMember(row) };
      }),

    listMembers: (roomId) =>
      runSync("listMembers", () => {
        const rows = db
          .prepare("SELECT * FROM room_members WHERE room_id = ? ORDER BY rowid ASC")
          .all(roomId) as unknown as RoomMemberRow[];
        return rows.map(mapMember);
      }),

    addMember: (input) =>
      runSync("addMember", () => {
        const memberId = input.id ?? (`rmem_${NodeCrypto.randomUUID()}` as RoomMemberId);
        db.exec("BEGIN");
        try {
          db.prepare(
            `INSERT INTO room_members (
              id, room_id, handle, groups_json, role, role_prompt,
              environment_id, thread_id, write_access, let_cook, last_seen_seq, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            memberId,
            input.roomId,
            input.handle,
            JSON.stringify(input.groups),
            input.role,
            input.rolePrompt,
            input.environmentId,
            input.threadId,
            input.writeAccess,
            input.letCook ? 1 : 0,
            input.lastSeenRoomSeq,
            input.now,
          );
          db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(input.now, input.roomId);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        const row = db
          .prepare("SELECT * FROM room_members WHERE id = ?")
          .get(memberId) as unknown as RoomMemberRow;
        return mapMember(row);
      }),

    updateMember: (input) =>
      runSync("updateMember", () => {
        const existing = db
          .prepare("SELECT * FROM room_members WHERE room_id = ? AND id = ?")
          .get(input.roomId, input.memberId) as unknown as RoomMemberRow | undefined;
        if (existing === undefined) {
          throw new RoomServiceError({
            code: "not_found",
            message: `Member ${input.memberId} not found in room ${input.roomId}.`,
          });
        }
        const nextHandle = input.handle ?? (existing.handle as RoomHandle);
        const nextRole = input.role ?? (existing.role as RoomMemberRole);
        const nextGroups = input.groups ?? (parseStringArray(existing.groups_json) as RoomHandle[]);
        const nextRolePrompt = input.rolePrompt ?? existing.role_prompt;
        const nextWriteAccess = input.writeAccess ?? (existing.write_access as RoomWriteAccess);
        const nextLetCook = input.letCook ?? existing.let_cook !== 0;

        db.exec("BEGIN");
        try {
          db.prepare(
            `UPDATE room_members
             SET handle = ?, role = ?, groups_json = ?, role_prompt = ?, write_access = ?, let_cook = ?
             WHERE room_id = ? AND id = ?`,
          ).run(
            nextHandle,
            nextRole,
            JSON.stringify(nextGroups),
            nextRolePrompt,
            nextWriteAccess,
            nextLetCook ? 1 : 0,
            input.roomId,
            input.memberId,
          );
          db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(input.now, input.roomId);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        const updated = db
          .prepare("SELECT * FROM room_members WHERE id = ?")
          .get(input.memberId) as unknown as RoomMemberRow;
        return mapMember(updated);
      }),

    removeMember: (input) =>
      runSync("removeMember", () => {
        const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(input.roomId) as unknown as
          | RoomRow
          | undefined;
        if (room === undefined) {
          throw new RoomServiceError({
            code: "not_found",
            message: `Room ${input.roomId} not found.`,
          });
        }
        if (room.lead_member_id === input.memberId) {
          throw new RoomServiceError({
            code: "invalid_input",
            message: "Cannot remove the room lead member. Archive the room instead.",
          });
        }
        db.exec("BEGIN");
        try {
          const result = db
            .prepare("DELETE FROM room_members WHERE room_id = ? AND id = ?")
            .run(input.roomId, input.memberId);
          if (result.changes === 0) {
            throw new RoomServiceError({
              code: "not_found",
              message: `Member ${input.memberId} not found in room ${input.roomId}.`,
            });
          }
          db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(input.now, input.roomId);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      }),

    updateRoom: (input) =>
      runSync("updateRoom", () => {
        const existing = db.prepare("SELECT * FROM rooms WHERE id = ?").get(input.roomId) as
          | RoomRow
          | undefined;
        if (existing === undefined) {
          throw new RoomServiceError({
            code: "not_found",
            message: `Room ${input.roomId} not found.`,
          });
        }
        const nextTitle = input.title ?? existing.title;
        const nextWhiteboard = input.whiteboard ?? existing.whiteboard;
        const nextRules = input.rules ?? existing.rules;
        const nextWakePolicy = input.wakePolicy ?? (existing.wake_policy as RoomWakePolicy);
        const nextHopBudget = input.hopBudgetPerHumanTurn ?? existing.hop_budget;
        const nextHopsUsed = input.hopsUsedSinceHuman ?? existing.hops_used;
        const nextArchivedAt =
          input.archivedAt === undefined ? existing.archived_at : input.archivedAt;

        db.prepare(
          `UPDATE rooms
           SET title = ?, whiteboard = ?, rules = ?, wake_policy = ?, hop_budget = ?,
               hops_used = ?, archived_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextTitle,
          nextWhiteboard,
          nextRules,
          nextWakePolicy,
          nextHopBudget,
          nextHopsUsed,
          nextArchivedAt,
          input.now,
          input.roomId,
        );
        const updated = db
          .prepare("SELECT * FROM rooms WHERE id = ?")
          .get(input.roomId) as unknown as RoomRow;
        return mapRoom(updated);
      }),

    appendEntry: (input) =>
      runSync("appendEntry", () => {
        const entryId = input.id ?? (`rent_${NodeCrypto.randomUUID()}` as RoomEntryId);
        db.exec("BEGIN");
        try {
          db.prepare(
            `INSERT INTO room_entries (
              id, room_id, kind, from_handle, to_handles_json, woken_handles_json,
              proposed_wake_handles_json, proposal_approved_at, visibility,
              fanout_cluster_id, source_thread_id, source_run_id, text, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
          ).run(
            entryId,
            input.roomId,
            input.kind,
            input.fromHandle,
            JSON.stringify(input.toHandles),
            JSON.stringify(input.wokenHandles),
            JSON.stringify(input.proposedWakeHandles ?? []),
            input.visibility,
            input.fanoutClusterId ?? null,
            input.sourceThreadId ?? null,
            input.sourceRunId ?? null,
            input.text,
            input.now,
          );
          db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(input.now, input.roomId);
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        const row = db
          .prepare("SELECT * FROM room_entries WHERE id = ?")
          .get(entryId) as unknown as RoomEntryRow;
        return mapEntry(row);
      }),

    listEntries: (input) =>
      runSync("listEntries", () => {
        const afterSeq = input.afterSeq ?? 0;
        const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
        const rows = db
          .prepare(
            `SELECT * FROM room_entries
             WHERE room_id = ? AND seq > ?
             ORDER BY seq ASC
             LIMIT ?`,
          )
          .all(input.roomId, afterSeq, limit) as unknown as RoomEntryRow[];
        return rows.map(mapEntry);
      }),

    getEntry: (roomId, entryId) =>
      runSync("getEntry", () => {
        const row = db
          .prepare("SELECT * FROM room_entries WHERE room_id = ? AND id = ?")
          .get(roomId, entryId) as unknown as RoomEntryRow | undefined;
        return row === undefined ? null : mapEntry(row);
      }),

    markProposalApproved: (input) =>
      runSync("markProposalApproved", () => {
        const existing = db
          .prepare("SELECT * FROM room_entries WHERE room_id = ? AND id = ?")
          .get(input.roomId, input.entryId) as unknown as RoomEntryRow | undefined;
        if (existing === undefined) {
          throw new RoomServiceError({
            code: "not_found",
            message: `Room entry ${input.entryId} not found.`,
          });
        }
        db.prepare(
          `UPDATE room_entries
           SET proposal_approved_at = ?, woken_handles_json = ?
           WHERE room_id = ? AND id = ?`,
        ).run(input.now, JSON.stringify(input.wokenHandles), input.roomId, input.entryId);
        db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(input.now, input.roomId);
        const updated = db
          .prepare("SELECT * FROM room_entries WHERE id = ?")
          .get(input.entryId) as unknown as RoomEntryRow;
        return mapEntry(updated);
      }),

    getLatestSeq: (roomId) =>
      runSync("getLatestSeq", () => {
        const row = db
          .prepare("SELECT COALESCE(MAX(seq), 0) AS latest FROM room_entries WHERE room_id = ?")
          .get(roomId) as unknown as { readonly latest: number } | undefined;
        return row?.latest ?? 0;
      }),

    countUnreadForMember: (input) =>
      runSync("countUnreadForMember", () => {
        const rows = db
          .prepare(
            `SELECT from_handle, to_handles_json, visibility
             FROM room_entries
             WHERE room_id = ? AND seq > ?`,
          )
          .all(input.roomId, input.afterSeq) as unknown as ReadonlyArray<{
          readonly from_handle: string;
          readonly to_handles_json: string;
          readonly visibility: string;
        }>;
        let count = 0;
        const handleLower = input.memberHandle.toLowerCase();
        for (const row of rows) {
          if (row.from_handle.toLowerCase() === handleLower) continue;
          if (row.visibility === "room") {
            count += 1;
            continue;
          }
          const toHandles = parseStringArray(row.to_handles_json);
          if (toHandles.some((h) => h.toLowerCase() === handleLower)) {
            count += 1;
          }
        }
        return count;
      }),

    advanceMemberCursor: (input) =>
      runSync("advanceMemberCursor", () => {
        db.prepare(
          `UPDATE room_members
           SET last_seen_seq = MAX(last_seen_seq, ?)
           WHERE room_id = ? AND id = ?`,
        ).run(input.seq, input.roomId, input.memberId);
      }),

    hasEntryForSourceRun: (input) =>
      runSync("hasEntryForSourceRun", () => {
        const row = db
          .prepare(
            `SELECT 1 AS found FROM room_entries
             WHERE room_id = ? AND source_thread_id = ? AND source_run_id = ?
             LIMIT 1`,
          )
          .get(input.roomId, input.threadId, input.runId) as unknown as
          | { found: number }
          | undefined;
        return row !== undefined;
      }),

    incrementHopsUsed: (input) =>
      runSync("incrementHopsUsed", () => {
        db.prepare(`UPDATE rooms SET hops_used = hops_used + ?, updated_at = ? WHERE id = ?`).run(
          input.delta,
          input.now,
          input.roomId,
        );
        const updated = db
          .prepare("SELECT * FROM rooms WHERE id = ?")
          .get(input.roomId) as unknown as RoomRow;
        return mapRoom(updated);
      }),
  };
}

export const layerMemory: Layer.Layer<RoomStore> = Layer.effect(
  RoomStore,
  Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(":memory:")),
    (db) => Effect.sync(() => db.close()),
  ).pipe(Effect.map(makeRoomStoreFromDatabase)),
);

export const layer: Layer.Layer<RoomStore, never, ServerConfig.ServerConfig> = Layer.effect(
  RoomStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const dbPath = NodePath.join(config.stateDir, ROOMS_DB_FILENAME);
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => {
        NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
        const opened = new NodeSqlite.DatabaseSync(dbPath);
        try {
          NodeFS.chmodSync(dbPath, 0o600);
        } catch {
          // Best-effort on non-POSIX filesystems.
        }
        return opened;
      }),
      (opened) =>
        Effect.sync(() => {
          try {
            opened.close();
          } catch {
            // Ignore double-close on shutdown.
          }
        }),
    );
    return makeRoomStoreFromDatabase(db);
  }),
);
