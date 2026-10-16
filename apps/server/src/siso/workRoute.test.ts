import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse, HttpRouter } from "effect/http";
import { describe, expect, it } from "vite-plus/test";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerSisoWorkRoute } from "./workRoute.ts";

function fixture(scopes: ReadonlyArray<AuthEnvironmentScope>, body: unknown) {
  let requests = 0;
  const client = HttpClient.make((request) => {
    requests++;
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
  });
  const runtime = HttpRouter.toWebHandler(
    layerSisoWorkRoute.pipe(
      Layer.provideMerge(
        Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
          authenticateHttpRequest: () =>
            Effect.succeed({
              sessionId: AuthSessionId.make("fixture"),
              subject: "fixture",
              method: "bearer-access-token",
              scopes,
            }),
        } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]),
      ),
      Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
    ),
    { disableLogger: true },
  );
  return { ...runtime, requests: () => requests };
}

describe("SISO Work route", () => {
  it("provides the work service to the request handler", async () => {
    const api = fixture([AuthOrchestrationReadScope], { updated: "2026-10-16", tasks: [] });
    try {
      const response = await api.handler(new Request("http://fixture/api/siso/work?view=tasks"));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ updated: "2026-10-16", tasks: [] });
      expect(api.requests()).toBe(1);
    } finally {
      await api.dispose();
    }
  });
  it("does not request private upstream data without read scope", async () => {
    const api = fixture([], { updated: "2026-10-16", tasks: [] });
    try {
      expect((await api.handler(new Request("http://fixture/api/siso/work"))).status).toBe(401);
      expect(api.requests()).toBe(0);
    } finally {
      await api.dispose();
    }
  });
  it("reports invalid upstream task data as unavailable", async () => {
    const api = fixture([AuthOrchestrationReadScope], { tasks: "invalid" });
    try {
      const response = await api.handler(new Request("http://fixture/api/siso/work"));
      expect(response.status).toBe(502);
      expect(await response.text()).toContain("unavailable");
    } finally {
      await api.dispose();
    }
  });
});
