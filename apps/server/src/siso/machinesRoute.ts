// @effect-diagnostics nodeBuiltinImport:off -- machines.json is a plain file an agent writes (siso/add-machine.sh).
// @effect-diagnostics preferSchemaOverJson:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: other SISO Code servers every client of this one pairs with by itself (Shaan, 17 Oct: "let my agents handle
    all of this"). `machines.json` maps a name to `{ label, url, environmentId, token }`, where `token` is a bearer
    session on that machine holding access:write plus the standard client scopes. An agent adds a machine with
    siso/add-machine.sh; deleting its entry stops new clients from pairing (paired ones keep their connection until
    removed in Settings > Connections).
    GET answers the machines without their tokens; POST { name } mints a fresh one-time pairing code on that machine,
    so each client (desktop, Agent Base's web view, a browser) gets its own credential. */
export const SISO_MACHINES_PATH = "/api/siso/machines";
export const SISO_MACHINES_PAIR_PATH = "/api/siso/machines/pair";
const MACHINES_FILE = NodePath.join(NodeOS.homedir(), ".local/state/siso-code/machines.json");

type Machine = { label?: unknown; url?: unknown; environmentId?: unknown; token?: unknown };

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

const signedIn = (scope: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    return session._tag === "Some" && session.value.scopes.includes(scope as never);
  });

const readMachines = (file: string): Record<string, Machine> => {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const baseUrl = (url: unknown) => {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
};

export const makeSisoMachinesRoutes = (file: string) =>
  [
    HttpRouter.add(
      "GET",
      SISO_MACHINES_PATH,
      Effect.gen(function* () {
        if (!(yield* signedIn(AuthOrchestrationReadScope)))
          return reply(401, { error: "Not signed in." });
        const machines = Object.entries(readMachines(file)).flatMap(([name, machine]) => {
          const url = baseUrl(machine?.url);
          if (!url || typeof machine.token !== "string") return [];
          return [
            {
              name,
              label: typeof machine.label === "string" ? machine.label : name,
              url,
              ...(typeof machine.environmentId === "string"
                ? { environmentId: machine.environmentId }
                : {}),
            },
          ];
        });
        return reply(200, { machines });
      }),
    ),
    HttpRouter.add(
      "POST",
      SISO_MACHINES_PAIR_PATH,
      Effect.gen(function* () {
        if (!(yield* signedIn(AuthOrchestrationOperateScope)))
          return reply(401, { error: "Not signed in." });
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = (yield* request.json.pipe(Effect.orElseSucceed(() => ({})))) as {
          name?: unknown;
        };
        const machine = typeof body.name === "string" ? readMachines(file)[body.name] : undefined;
        const url = baseUrl(machine?.url);
        if (!machine || !url || typeof machine.token !== "string")
          return reply(404, { error: "No such machine." });
        const client = yield* HttpClient.HttpClient;
        const minted = yield* client
          .execute(
            HttpClientRequest.post(`${url}/api/auth/pairing-token`).pipe(
              HttpClientRequest.bearerToken(machine.token),
              HttpClientRequest.bodyJsonUnsafe({ label: "SISO auto-pair" }),
            ),
          )
          .pipe(
            Effect.flatMap((response) =>
              response.status === 200 ? response.json : Effect.succeed(null),
            ),
            Effect.timeout("10 seconds"),
            Effect.option,
          );
        const credential =
          minted._tag === "Some"
            ? (minted.value as { credential?: unknown }).credential
            : undefined;
        if (typeof credential !== "string")
          return reply(502, { error: `${body.name} did not issue a pairing code.` });
        return reply(200, { host: url, pairingCode: credential });
      }),
    ),
  ] as const;

export const [layerSisoMachinesRoute, layerSisoMachinesPairRoute] =
  makeSisoMachinesRoutes(MACHINES_FILE);
