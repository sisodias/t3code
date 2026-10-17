// @effect-diagnostics nodeBuiltinImport:off -- the fixture writes a real machines.json.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { makeSisoMachinesRoutes } from "./machinesRoute.ts";

const MINI = {
  label: "Mac mini",
  url: "https://mini.example.ts.net:5491",
  environmentId: "env-mini",
  token: "mini-bearer",
};

function fixture(scopes: ReadonlyArray<AuthEnvironmentScope>) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "siso-machines-"));
  const file = NodePath.join(dir, "machines.json");
  NodeFS.writeFileSync(file, JSON.stringify({ mini: MINI, broken: { url: "ftp://x" } }));
  const calls: Array<{ url: string; authorization: string | undefined }> = [];
  const client = HttpClient.make((request) => {
    calls.push({ url: request.url, authorization: request.headers["authorization"] });
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ id: "p1", credential: "one-time" })),
    );
  });
  const [list, pair] = makeSisoMachinesRoutes(file);
  const runtime = HttpRouter.toWebHandler(
    Layer.mergeAll(list, pair).pipe(
      Layer.provideMerge(
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
          authenticateHttpRequest: () =>
            Effect.succeed({
              sessionId: AuthSessionId.make("fixture"),
              subject: "fixture",
              method: "browser-session-cookie",
              scopes,
            }),
        } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
      ),
      Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
    ),
    { disableLogger: true },
  );
  const pairRequest = (name: string) =>
    runtime.handler(
      new Request("http://fixture/api/siso/machines/pair", {
        method: "POST",
        body: JSON.stringify({ name }),
        headers: { "content-type": "application/json" },
      }),
    );
  return { ...runtime, calls, pairRequest };
}

describe("SISO machines route", () => {
  it("lists machines without their tokens", async () => {
    const api = fixture([AuthOrchestrationReadScope]);
    try {
      const response = await api.handler(new Request("http://fixture/api/siso/machines"));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("mini-bearer");
      expect(JSON.parse(text)).toEqual({
        machines: [{ name: "mini", label: "Mac mini", url: MINI.url, environmentId: "env-mini" }],
      });
    } finally {
      await api.dispose();
    }
  });

  it("mints a one-time pairing code on the machine with its bearer", async () => {
    const api = fixture([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    try {
      const response = await api.pairRequest("mini");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ host: MINI.url, pairingCode: "one-time" });
      expect(api.calls).toEqual([
        { url: `${MINI.url}/api/auth/pairing-token`, authorization: "Bearer mini-bearer" },
      ]);
    } finally {
      await api.dispose();
    }
  });

  it("never reaches the machine for a reader or an unknown name", async () => {
    const reader = fixture([AuthOrchestrationReadScope]);
    const operator = fixture([AuthOrchestrationOperateScope]);
    try {
      expect((await reader.pairRequest("mini")).status).toBe(401);
      expect((await operator.pairRequest("nope")).status).toBe(404);
      expect([...reader.calls, ...operator.calls]).toEqual([]);
    } finally {
      await reader.dispose();
      await operator.dispose();
    }
  });
});
