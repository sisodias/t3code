import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import { HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: every login's plan usage for the composer's context hover (apps/web/src/siso/PlansCard.tsx). Agent Base's
    usage service already samples each Claude login (5-hour and weekly windows, resets) and Codex credits; this relays
    its `data` so remote clients get it too (Agent Base only answers loopback and allows one origin). */
export const SISO_USAGE_PATH = "/api/siso/usage";
const AGENT_BASE_USAGE = `${process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401"}/api/usage`;

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

export const layerSisoUsageRoute = HttpRouter.add(
  "GET",
  SISO_USAGE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope)) {
      return reply(401, { error: "Not signed in to this environment." });
    }
    const httpClient = yield* HttpClient.HttpClient;
    return yield* httpClient.get(AGENT_BASE_USAGE).pipe(
      Effect.flatMap((response) => response.json),
      Effect.map((body) => reply(200, (body as { data?: unknown }).data ?? null)),
      Effect.timeout(Duration.seconds(10)),
      Effect.orElseSucceed(() =>
        reply(502, { error: "Agent Base is not answering on 127.0.0.1:5401." }),
      ),
    );
  }),
);
