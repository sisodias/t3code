// @effect-diagnostics nodeBuiltinImport:off -- ids from node:crypto, like the other siso routes' node imports.
// @effect-diagnostics preferSchemaOverJson:off -- a two-field body from a local shell script.
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** SISO: a seat compacts itself (the `self-compact` skill, run inside a SISO Code thread).
    POST { session, resume? } from the seat's own shell: `session` is its `CLAUDE_CODE_SESSION_ID`, which T3 uses as
    the Claude thread's native id. Queues `/compact` behind the seat's current turn, the same native turn the
    composer's Compact button sends, then `resume` as the next turn. Only from this machine (loopback), and only for
    a session id a thread already holds, so nothing compacts unless the seat itself asked. */
export const SISO_COMPACT_PATH = "/api/siso/compact";

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

const isLoopback = (address: string | null | undefined) =>
  address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";

export const layerSisoCompactRoute = HttpRouter.add(
  "POST",
  SISO_COMPACT_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const source = request.source as { socket?: { remoteAddress?: string | null } } | undefined;
    if (!isLoopback(source?.socket?.remoteAddress)) return reply(403, { error: "Local only." });
    const body = (yield* request.json.pipe(Effect.orElseSucceed(() => null))) as {
      session?: unknown;
      resume?: unknown;
    } | null;
    const session = typeof body?.session === "string" ? body.session.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(session))
      return reply(400, { error: "session is a Claude session id." });
    const resume = typeof body?.resume === "string" ? body.resume.trim().slice(0, 4000) : "";

    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ threadId: string; projectId: string }>`
      SELECT p.thread_id AS "threadId", t.project_id AS "projectId"
      FROM orchestration_v2_projection_provider_threads p
      JOIN orchestration_v2_projection_threads t ON t.thread_id = p.thread_id
      WHERE json_extract(p.payload_json, '$.nativeThreadRef.nativeId') = ${session}
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      LIMIT 1
    `.pipe(Effect.orElseSucceed(() => []));
    const target = rows[0];
    if (!target) return reply(404, { error: "No thread holds that session." });

    const threads = yield* ThreadManagementService.ThreadManagementService;
    const queue = (text: string) =>
      threads.sendToThread({
        projectId: ProjectId.make(target.projectId),
        commandId: CommandId.make(`siso-compact:${NodeCrypto.randomUUID()}`),
        threadId: ThreadId.make(target.threadId),
        messageId: MessageId.make(`siso-compact:${NodeCrypto.randomUUID()}`),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
      });
    const compacted = yield* queue("/compact").pipe(Effect.result);
    if (compacted._tag === "Failure") return reply(409, { error: String(compacted.failure) });
    if (resume) yield* queue(resume).pipe(Effect.ignore);
    return reply(200, { ok: true, threadId: target.threadId });
  }),
);
