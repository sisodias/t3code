import { SisoConsoleFeed, SisoTaskIndex } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

const BASE = process.env.SISO_AGENT_BASE_URL ?? "http://127.0.0.1:5401";
export class SisoWorkError extends Schema.TaggedError<SisoWorkError>()("SisoWorkError", {
  message: Schema.String,
}) {}
export class SisoWork extends Context.Service<
  SisoWork,
  {
    readonly tasks: () => Effect.Effect<SisoTaskIndex, SisoWorkError>;
    readonly console: () => Effect.Effect<SisoConsoleFeed, SisoWorkError>;
    readonly image: (
      path: string,
    ) => Effect.Effect<{ bytes: Uint8Array; contentType: string }, SisoWorkError>;
    readonly html: (id: string) => Effect.Effect<string, SisoWorkError>;
  }
>()("t3/siso/WorkService/SisoWork") {}

export const layerSisoWork = Layer.effect(
  SisoWork,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const get = (path: string) =>
      client.get(`${BASE}${path}`).pipe(
        Effect.flatMap((response) =>
          Effect.gen(function* () {
            if (response.status !== 200)
              return yield* new SisoWorkError({ message: "Agent Base could not serve this view." });
            return yield* response.text;
          }),
        ),
        Effect.timeout(Duration.seconds(10)),
        Effect.mapError(
          () => new SisoWorkError({ message: "Agent Base could not serve this view." }),
        ),
      );
    return SisoWork.of({
      tasks: () =>
        get("/api/a0/tasks").pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SisoTaskIndex))),
          Effect.mapError(() => new SisoWorkError({ message: "Task data could not be read." })),
        ),
      console: () =>
        get("/api/console").pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SisoConsoleFeed))),
          Effect.mapError(() => new SisoWorkError({ message: "Console data could not be read." })),
        ),
      image: (path) =>
        Effect.gen(function* () {
          let decoded: string;
          try {
            decoded = decodeURIComponent(path);
          } catch {
            return yield* new SisoWorkError({ message: "Invalid evidence path." });
          }
          if (
            !decoded.startsWith("/api/timeline/gallery/") ||
            decoded.includes("\\") ||
            decoded.includes("?") ||
            decoded.includes("#") ||
            decoded.split("/").some((part) => part === "." || part === "..") ||
            !/\.(png|jpe?g|webp)$/i.test(decoded)
          )
            return yield* new SisoWorkError({ message: "Invalid evidence path." });
          const response = yield* client.get(`${BASE}${path}`);
          if (response.status !== 200)
            return yield* new SisoWorkError({ message: "Evidence is unavailable." });
          const contentType = response.headers["content-type"] ?? "";
          if (!/^image\/(png|jpeg|webp)(;|$)/i.test(contentType))
            return yield* new SisoWorkError({ message: "Invalid evidence content." });
          const buffer = yield* response.arrayBuffer;
          return { bytes: new Uint8Array(buffer), contentType };
        }).pipe(
          Effect.timeout(Duration.seconds(10)),
          Effect.mapError(() => new SisoWorkError({ message: "Evidence could not be read." })),
        ),
      html: (id) =>
        /^[A-Za-z0-9_.-]{1,180}$/.test(id)
          ? get(`/api/console/cards/${encodeURIComponent(id)}/html`)
          : Effect.fail(new SisoWorkError({ message: "Invalid Console card." })),
    });
  }),
);
