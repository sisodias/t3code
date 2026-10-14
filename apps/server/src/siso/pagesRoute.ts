// @effect-diagnostics preferSchemaOverJson:off -- the console's own small JSON reply.
import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: pages an agent posted to the SISO console (127.0.0.1:8891, `console-post`), shown on its thread and seat page
    (apps/web/src/siso/ThreadPages.tsx). GET ?thread=<thread id> answers `{ pages }`, newest first. The console stays
    the store: `console-post` tags each card with the poster's `CLAUDE_CODE_SESSION_ID`, which T3 holds as the native
    id of the thread's Claude provider threads, so every session the thread has had is asked for. */
export const SISO_PAGES_PATH = "/api/siso/pages";
const CONSOLE = process.env.SISO_CONSOLE_URL ?? "http://127.0.0.1:8891";

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

export const layerSisoPagesRoute = HttpRouter.add(
  "GET",
  SISO_PAGES_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope))
      return reply(401, { error: "Sign in first." });
    const thread = new URL(request.url, "http://x").searchParams.get("thread") ?? "";
    if (!thread) return reply(400, { error: "thread is required." });

    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ nativeId: string | null }>`
      SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS "nativeId"
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id = ${thread}
    `.pipe(Effect.orElseSucceed(() => []));
    const sessions = rows.flatMap((row) => (row.nativeId ? [row.nativeId] : []));
    if (sessions.length === 0) return reply(200, { pages: [] });

    const httpClient = yield* HttpClient.HttpClient;
    return yield* httpClient
      .get(`${CONSOLE}/pages`, { urlParams: { session: sessions.join(",") } })
      .pipe(
        Effect.flatMap((response) => response.json),
        Effect.map((body) => {
          const pages = (body as { pages?: unknown }).pages;
          return reply(200, { pages: Array.isArray(pages) ? pages : [] });
        }),
        Effect.timeout(Duration.seconds(5)),
        Effect.orElseSucceed(() => reply(502, { error: "The SISO console is not answering." })),
      );
  }),
);
