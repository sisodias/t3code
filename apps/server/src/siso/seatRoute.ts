// @effect-diagnostics nodeBuiltinImport:off -- the seat's own .agents files, read fresh on every request.
// @effect-diagnostics globalDate:off
// @effect-diagnostics globalDateInEffect:off
// @effect-diagnostics preferSchemaOverJson:off -- TASKS.json is a plain file other agents write by hand.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: the seat page (apps/web/src/siso/SeatPage.tsx).
    GET ?thread=<seat thread>&cwd=<seat home> answers the threads the seat launched and its work files.
    - launched: threads whose FIRST message was sent from the seat's thread (`senderThreadId`, which T3 writes for
      sub-agents, t3_thread_launch and create_threads). A thread the seat only messaged later is not counted.
    - brief / tasks / log: `<cwd>/.agents/BRIEF.md`, `TASKS.json`, `LOG.md`, read live (any agent may edit them).
    POST { cwd, title } adds a todo to TASKS.json. Homes are limited to ~/SISO_Workspace. */
export const SISO_SEAT_PATH = "/api/siso/seat";
export const SISO_SEAT_TASK_PATH = "/api/siso/seat/task";
const ROOT = NodePath.join(NodeOS.homedir(), "SISO_Workspace");
const LOG_LINES = 20;

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

const signedIn = (scope: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    return session._tag === "Some" && session.value.scopes.includes(scope as never);
  });

/** The seat's .agents folder, or null for a home outside the workspace. */
const agentsDir = (cwd: string | null | undefined) => {
  if (!cwd) return null;
  const home = NodePath.resolve(cwd);
  return home === ROOT || home.startsWith(`${ROOT}/`) ? NodePath.join(home, ".agents") : null;
};
const readText = (file: string) => {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
type Task = { id: string; title: string; status: string; by?: string; updated?: string };
const readTasks = (dir: string): Task[] | null => {
  const raw = readText(NodePath.join(dir, "TASKS.json"));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => t && typeof t.title === "string") : [];
  } catch {
    return [];
  }
};

export const layerSisoSeatRoute = HttpRouter.add(
  "GET",
  SISO_SEAT_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationReadScope)))
      return reply(401, { error: "Not signed in." });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://siso");
    const thread = url.searchParams.get("thread");
    const dir = agentsDir(url.searchParams.get("cwd"));
    let launched: ReadonlyArray<{ threadId: string; at: string }> = [];
    if (thread) {
      const sql = yield* SqlClient.SqlClient;
      launched = yield* sql<{ threadId: string; at: string }>`
        SELECT m.thread_id AS "threadId", m.created_at AS "at"
        FROM orchestration_v2_projection_messages m
        JOIN (
          SELECT thread_id, MIN(created_at) AS first_at
          FROM orchestration_v2_projection_messages
          GROUP BY thread_id
        ) f ON f.thread_id = m.thread_id AND f.first_at = m.created_at
        WHERE json_extract(m.payload_json, '$.senderThreadId') = ${thread}
          AND m.thread_id <> ${thread}
        ORDER BY m.created_at DESC
        LIMIT 200
      `.pipe(Effect.orElseSucceed(() => []));
    }
    const log = dir ? readText(NodePath.join(dir, "LOG.md")) : null;
    return reply(200, {
      launched,
      brief: dir ? readText(NodePath.join(dir, "BRIEF.md")) : null,
      tasks: dir ? readTasks(dir) : null,
      log:
        log === null
          ? null
          : log
              .split("\n")
              .filter((l) => l.trim() && !l.startsWith("# "))
              .slice(0, LOG_LINES),
    });
  }),
);

export const layerSisoSeatTaskRoute = HttpRouter.add(
  "POST",
  SISO_SEAT_TASK_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationOperateScope)))
      return reply(401, { error: "Not signed in." });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as {
      cwd?: string;
      title?: string;
    };
    const dir = agentsDir(body.cwd);
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 300) : "";
    if (!dir || !title) return reply(400, { error: "A seat home and a title are needed." });
    // Read, append, write in one tick: another agent's edit between our read and write is the only race, and it is
    // as narrow as Node's synchronous I/O allows.
    const tasks = readTasks(dir) ?? [];
    const now = new Date().toISOString();
    const task: Task = {
      id: `t-${Date.now().toString(36)}`,
      title,
      status: "todo",
      by: "Shaan",
      updated: now,
    };
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(dir, "TASKS.json"),
      `${JSON.stringify([...tasks, task], null, 2)}\n`,
    );
    return reply(200, { task });
  }),
);

/** SISO: the hub board on ECOSYSTEM's seat page. GET answers one row per hub in
    siso-os-release/ecosystem/hubs.json with its stage (idea, research, spec, building or live, read from the free-text
    `stage`), subdomain, seat and that seat's open tasks (TASKS.json in the seat's home from t3-seats.json). */
export const SISO_HUBS_PATH = "/api/siso/hubs";
const HUBS_FILE = NodePath.join(ROOT, "SISO_Agents/siso-os-release/ecosystem/hubs.json");
const SEATS_FILE = NodePath.join(NodeOS.homedir(), ".local/state/agent-base/t3-seats.json");
// Seats renamed or merged since hubs.json was written (14 Oct: Code into Software, Library into Ecosystem).
const SEAT_NOW: Record<string, string> = {
  LIBRARY: "ECOSYSTEM",
  RELEASE: "ECOSYSTEM",
  HARNESS: "AGENTS-HUB",
  "CODE-HUB": "SOFTWARE-HUB",
};
// Hubs whose owner moved with the 14 Oct merge rather than a rename.
const HUB_SEAT: Record<string, string> = { code: "SOFTWARE-HUB", software: "SOFTWARE-HUB" };
const stageKind = (stage: string) => {
  const s = stage.toLowerCase();
  if (/^live|\blive\b/.test(s)) return "live";
  if (/build/.test(s)) return "building";
  if (/spec/.test(s)) return "spec";
  if (/research|map/.test(s)) return "research";
  return "idea";
};
const readJson = (file: string): unknown => {
  const raw = readText(file);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export const layerSisoHubsRoute = HttpRouter.add(
  "GET",
  SISO_HUBS_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationReadScope)))
      return reply(401, { error: "Not signed in." });
    const file = readJson(HUBS_FILE) as { hubs?: ReadonlyArray<Record<string, unknown>> } | null;
    const seats = (readJson(SEATS_FILE) ?? {}) as Record<string, { cwd?: string }>;
    const hubs = (file?.hubs ?? []).map((h) => {
      const owner = typeof h.owner === "string" ? h.owner : "";
      const seat = HUB_SEAT[String(h.id)] ?? SEAT_NOW[owner.toUpperCase()] ?? owner;
      const dir = agentsDir(seats[seat]?.cwd);
      const tasks = dir ? readTasks(dir) : null;
      const stage = typeof h.stage === "string" ? h.stage : "";
      return {
        id: String(h.id ?? ""),
        name: String(h.name ?? h.id ?? ""),
        subdomain: typeof h.subdomain === "string" ? h.subdomain : null,
        stage,
        stageKind: stageKind(stage),
        seat: seat || null,
        open: tasks === null ? null : tasks.filter((t) => t.status !== "done").length,
      };
    });
    return reply(200, { hubs });
  }),
);

/** SISO: where each seat runs (`runsOn` in t3-seats.json: "laptop" when absent, or "mini" for a seat moved to the Mac
    mini's own SISO Code server, .agents/adr/0001-seats-on-the-mini.md). The org chart marks those seats and opens their
    pinned thread in the mini's environment. */
export const SISO_SEAT_HOSTS_PATH = "/api/siso/seat-hosts";
export const layerSisoSeatHostsRoute = HttpRouter.add(
  "GET",
  SISO_SEAT_HOSTS_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationReadScope)))
      return reply(401, { error: "Not signed in." });
    const seats = (readJson(SEATS_FILE) ?? {}) as Record<string, { runsOn?: unknown }>;
    const hosts: Record<string, string> = {};
    for (const [name, seat] of Object.entries(seats)) {
      if (typeof seat?.runsOn === "string" && seat.runsOn !== "laptop") hosts[name] = seat.runsOn;
    }
    return reply(200, { hosts });
  }),
);
