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

/** SISO: token spend for the Usage page's spend panel (apps/web/src/siso/SpendPanel.tsx): Agent Base's scan of every
    login's transcripts (totals today, week, month and all time; per login and model; 30 days; hour of day). Relayed
    as is, like the usage route above. */
export const SISO_TOKENS_PATH = "/api/siso/tokens";
const AGENT_BASE_TOKENS = `${process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401"}/api/tokens`;

export const layerSisoTokensRoute = HttpRouter.add(
  "GET",
  SISO_TOKENS_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope)) {
      return reply(401, { error: "Not signed in to this environment." });
    }
    const httpClient = yield* HttpClient.HttpClient;
    return yield* httpClient.get(AGENT_BASE_TOKENS).pipe(
      Effect.flatMap((response) => response.json),
      Effect.map((body) => reply(200, body)),
      Effect.timeout(Duration.seconds(30)),
      Effect.orElseSucceed(() =>
        reply(502, { error: "Agent Base is not answering on 127.0.0.1:5401." }),
      ),
    );
  }),
);

/** SISO: the Servers page (apps/web/src/siso/ServersPage.tsx): Agent Base's live probe of every machine (health,
    services, agents, tokens today). Relayed as is. */
export const SISO_SERVERS_PATH = "/api/siso/servers";
const AGENT_BASE_SERVERS = `${process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401"}/api/servers`;

export const layerSisoServersRoute = HttpRouter.add(
  "GET",
  SISO_SERVERS_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope)) {
      return reply(401, { error: "Not signed in to this environment." });
    }
    const httpClient = yield* HttpClient.HttpClient;
    return yield* httpClient.get(AGENT_BASE_SERVERS).pipe(
      Effect.flatMap((response) => response.json),
      Effect.map((body) => reply(200, body)),
      Effect.timeout(Duration.seconds(20)),
      Effect.orElseSucceed(() =>
        reply(502, { error: "Agent Base is not answering on 127.0.0.1:5401." }),
      ),
    );
  }),
);
