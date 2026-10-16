import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerSisoWork, SisoWork } from "./WorkService.ts";

export const layerSisoWorkRoute = HttpRouter.add(
  "GET",
  "/api/siso/work",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (session._tag === "None" || !session.value.scopes.includes(AuthOrchestrationReadScope))
      return HttpServerResponse.empty({ status: 401 });
    const params = new URL(request.url, "http://siso").searchParams;
    const work = yield* SisoWork;
    if (params.get("view") === "image")
      return yield* work.image(params.get("path") ?? "").pipe(
        Effect.map((image) =>
          HttpServerResponse.uint8Array(image.bytes, {
            contentType: image.contentType,
            headers: {
              "cache-control": "private, max-age=60",
              "x-content-type-options": "nosniff",
            },
          }),
        ),
        Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404 })),
      );
    if (params.get("view") === "html")
      return yield* work.html(params.get("id") ?? "").pipe(
        Effect.map((body) =>
          HttpServerResponse.text(body, {
            contentType: "text/html",
            headers: {
              "content-security-policy": "sandbox allow-scripts allow-forms",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          }),
        ),
        Effect.orElseSucceed(() =>
          HttpServerResponse.text("This page could not be loaded.", { status: 502 }),
        ),
      );
    const result =
      params.get("view") === "console"
        ? work.console().pipe(Effect.map((body) => JSON.stringify(body)))
        : work.tasks().pipe(Effect.map((body) => JSON.stringify(body)));
    return yield* result.pipe(
      Effect.map((body) =>
        HttpServerResponse.text(body, {
          contentType: "application/json",
          headers: { "cache-control": "no-store" },
        }),
      ),
      Effect.orElseSucceed(() =>
        HttpServerResponse.text(
          JSON.stringify({ error: "Agent Base is unavailable. Retry shortly." }),
          { status: 502, contentType: "application/json" },
        ),
      ),
    );
  }).pipe(Effect.provide(layerSisoWork)),
);
