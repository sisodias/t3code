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

/** SISO: the org tree in the sidebar (apps/web/src/siso/OrgTree.tsx): every agent and the nav's workspaces. Relayed so a
    phone or another machine gets the tree too; a browser there cannot reach the laptop's 127.0.0.1:5401. */
export const SISO_AGENTS_PATH = "/api/siso/agents";
const AGENT_BASE_URL = process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401";

const signedIn = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  return session._tag === "Some" && session.value.scopes.includes(AuthOrchestrationReadScope);
});

export const layerSisoAgentsRoute = HttpRouter.add(
  "GET",
  SISO_AGENTS_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn)) return reply(401, { error: "Not signed in to this environment." });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const ifNoneMatch = request.headers["if-none-match"];
    const httpClient = yield* HttpClient.HttpClient;
    // The tree polls every 5 s; the ETag round trip keeps an unchanged tree to a 304.
    return yield* httpClient
      .get(`${AGENT_BASE_URL}/api/agents`, {
        headers: ifNoneMatch ? { "if-none-match": ifNoneMatch } : {},
      })
      .pipe(
        Effect.flatMap((response) => {
          const etag = response.headers["etag"];
          const headers = etag ? { etag } : undefined;
          return response.status === 304
            ? Effect.succeed(HttpServerResponse.empty({ status: 304, headers }))
            : response.text.pipe(
                Effect.map((body) =>
                  HttpServerResponse.text(body, {
                    status: response.status,
                    contentType: "application/json",
                    headers,
                  }),
                ),
              );
        }),
        Effect.timeout(Duration.seconds(10)),
        Effect.orElseSucceed(() =>
          reply(502, { error: "Agent Base is not answering on 127.0.0.1:5401." }),
        ),
      );
  }),
);

/** SISO: a workspace's logo for the org tree (`?id=<workspace id>`), relayed for the same reason. */
export const SISO_WORKSPACE_LOGO_PATH = "/api/siso/workspace-logo";

export const layerSisoWorkspaceLogoRoute = HttpRouter.add(
  "GET",
  SISO_WORKSPACE_LOGO_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn)) return HttpServerResponse.empty({ status: 401 });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const id = new URL(request.url, "http://local").searchParams.get("id") ?? "";
    if (!/^[\w.-]+$/.test(id)) return HttpServerResponse.empty({ status: 400 });
    const httpClient = yield* HttpClient.HttpClient;
    return yield* httpClient.get(`${AGENT_BASE_URL}/api/workspace-logos/${id}`).pipe(
      Effect.flatMap((response) =>
        response.status !== 200
          ? Effect.succeed(HttpServerResponse.empty({ status: 404 }))
          : response.arrayBuffer.pipe(
              Effect.map((bytes) =>
                HttpServerResponse.uint8Array(new Uint8Array(bytes), {
                  contentType: response.headers["content-type"] ?? "image/png",
                  headers: { "cache-control": "private, max-age=3600" },
                }),
              ),
            ),
      ),
      Effect.timeout(Duration.seconds(10)),
      Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 502 })),
    );
  }),
);
