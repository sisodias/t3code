import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SisoWork, SisoWorkError, layerSisoWork } from "./WorkService.ts";

function fixture(response: () => Response) {
  const requests: string[] = [];
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, response()));
  });
  const layer = layerSisoWork.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));
  const run = <A>(operation: (work: SisoWork["Service"]) => Effect.Effect<A, SisoWorkError>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        return yield* operation(yield* SisoWork);
      }).pipe(Effect.provide(layer)),
    );
  return { requests, run };
}

describe("SISO Work views", () => {
  it("decodes task data and rejects malformed upstream data", async () => {
    const valid = fixture(() => Response.json({ updated: "2026-10-16", tasks: [] }));
    expect(await valid.run((work) => work.tasks())).toEqual({ updated: "2026-10-16", tasks: [] });
    const invalid = fixture(() => Response.json({ tasks: "wrong" }));
    await expect(invalid.run((work) => work.tasks())).rejects.toThrow(
      "Task data could not be read",
    );
  });

  it("rejects evidence traversal and arbitrary origins before making a request", async () => {
    const api = fixture(() => new Response("image", { headers: { "content-type": "image/png" } }));
    for (const path of [
      "https://example.com/a.png",
      "/api/timeline/gallery/../private.png",
      "/api/timeline/gallery/%2e%2e/private.png",
      "/api/timeline/gallery/a.png?secret=x",
      "/api/timeline/gallery/a.svg",
    ]) {
      await expect(api.run((work) => work.image(path))).rejects.toThrow();
    }
    expect(api.requests).toEqual([]);
    expect(
      (await api.run((work) => work.image("/api/timeline/gallery/a.png"))).bytes.byteLength,
    ).toBe(5);
    expect(api.requests).toHaveLength(1);
  });

  it("rejects non-image responses and invalid Console card identities", async () => {
    const api = fixture(() => new Response("<html>", { headers: { "content-type": "text/html" } }));
    await expect(api.run((work) => work.image("/api/timeline/gallery/a.png"))).rejects.toThrow();
    await expect(api.run((work) => work.html("../../private"))).rejects.toThrow(
      "Invalid Console card",
    );
    expect(api.requests).toHaveLength(1);
  });
});
