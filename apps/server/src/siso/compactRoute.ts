// @effect-diagnostics nodeBuiltinImport:off -- ids from node:crypto, like the other siso routes' node imports.
// @effect-diagnostics preferSchemaOverJson:off -- a two-field body from a local shell script.
import * as NodeCrypto from "node:crypto";

import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { isNativeMaintenanceCommand } from "../orchestration-v2/CommandPolicy.ts";
import { queuedRunsInDeliveryOrder } from "../orchestration-v2/QueuedRunOrder.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** SISO: a seat compacts itself (the `self-compact` skill, run inside a SISO Code thread).
    POST { session, resume?, key? } from the seat's own shell: `session` is its `CLAUDE_CODE_SESSION_ID`, which T3 uses as
    the Claude thread's native id. Queues `/compact` behind the seat's current turn, the same native turn the
    composer's Compact button sends, then `resume` as the next turn. Only from this machine (loopback), and only for
    a session id a thread already holds, so nothing compacts unless the seat itself asked.
    A busy server can answer after the caller gave up, and each retry used to queue another /compact; five of them
    blocked Agent Zero's thread for an hour. So `key` names the request (a retry reuses it), and a thread that
    already has a /compact queued gets no second one. */
export const SISO_COMPACT_PATH = "/api/siso/compact";

/** Queues `/compact`, then `resume`, under ids derived from `key`, unless that key already ran or the thread
    already has a /compact waiting. */
export const armSelfCompact = Effect.fn("siso.armSelfCompact")(function* (input: {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly key: string;
  readonly resume: string;
}) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const alreadyQueued =
    (yield* threads.hasReceipt(CommandId.make(`siso-compact:${input.key}`))) ||
    (yield* threads.getThreadRecords(input.threadId, ["runs", "messages"]).pipe(
      Effect.map((projection) =>
        queuedRunsInDeliveryOrder(projection).some((run) => {
          const message = projection.messages.find((entry) => entry.id === run.userMessageId);
          return (
            message !== undefined &&
            isNativeMaintenanceCommand(message) &&
            message.text.trim().toLowerCase() === "/compact"
          );
        }),
      ),
      Effect.orElseSucceed(() => false),
    ));
  if (alreadyQueued) return { alreadyQueued: true };
  const queue = (suffix: string, text: string) =>
    threads.sendToThread({
      projectId: input.projectId,
      commandId: CommandId.make(`siso-compact:${input.key}${suffix}`),
      threadId: input.threadId,
      messageId: MessageId.make(`siso-compact:${input.key}${suffix}`),
      text,
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
  yield* queue("", "/compact");
  if (input.resume) yield* queue(":resume", input.resume).pipe(Effect.ignore);
  return { alreadyQueued: false };
});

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
      key?: unknown;
    } | null;
    const session = typeof body?.session === "string" ? body.session.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(session))
      return reply(400, { error: "session is a Claude session id." });
    const resume = typeof body?.resume === "string" ? body.resume.trim().slice(0, 4000) : "";
    const key =
      typeof body?.key === "string" && /^[\w:-]{8,80}$/.test(body.key)
        ? body.key
        : NodeCrypto.randomUUID();

    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ threadId: string; projectId: string }>`
      SELECT p.thread_id AS "threadId", t.project_id AS "projectId"
      FROM orchestration_v2_projection_provider_threads p
      JOIN orchestration_v2_projection_threads t ON t.thread_id = p.thread_id
      WHERE json_extract(p.payload_json, '$.nativeThreadRef.nativeId') = ${session}
        AND t.archived_at IS NULL AND t.deleted_at IS NULL
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.orElseSucceed(() => []),
    );
    const target = rows[0];
    if (!target) return reply(404, { error: "No thread holds that session." });

    const armed = yield* armSelfCompact({
      projectId: ProjectId.make(target.projectId),
      threadId: ThreadId.make(target.threadId),
      key,
      resume,
    }).pipe(Effect.result);
    if (armed._tag === "Failure") return reply(409, { error: String(armed.failure) });
    return reply(200, { ok: true, threadId: target.threadId, ...armed.success });
  }),
);
