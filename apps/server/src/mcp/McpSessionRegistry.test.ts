import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("environment-1");
const makeFakeHttpServer = (hostname: string, port = 43123) =>
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe(hostname, port),
    serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
  });
const fakeHttpServer = makeFakeHttpServer("127.0.0.1");
const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(environmentId),
  getDescriptor: Effect.die("unused"),
});

const makeRegistry = (now: () => number, httpServer = fakeHttpServer, secretsDir?: string) =>
  McpSessionRegistry.__testing
    .make({
      now,
      ...(secretsDir === undefined ? {} : { secretsDir }),
      livenessWindowMs: 100,
    })
    .pipe(
      Effect.provideService(HttpServer.HttpServer, httpServer),
      Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      Effect.provide(NodeServices.layer),
    );

it.effect("stores only a token hash, resolves the bearer token, and revokes by thread", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-1");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    expect(issued.config.endpoint).toBe("http://127.0.0.1:43123/mcp");
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect(token.length).toBeGreaterThan(20);

    const resolved = yield* registry.resolve(token);
    expect(resolved?.thread.threadId).toBe(threadId);
    expect(resolved?.capabilities).toEqual(
      new Set(["preview", "orchestration", "worktree", "pull-requests"]),
    );

    yield* registry.revokeThread(threadId);
    expect(yield* registry.resolve(token)).toBeUndefined();

    timestamp += 2_000;
  }),
);

it.effect("always grants pull-requests and gates browser and device access independently", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const withPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const withoutPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-no-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    const withDevice = yield* registry.issue({
      threadId: ThreadId.make("thread-device"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    const capabilitiesOf = (issued: typeof withPreview) =>
      registry
        .resolve(issued.config.authorizationHeader.replace(/^Bearer\s+/, ""))
        .pipe(Effect.map((scope) => [...(scope?.capabilities ?? [])].sort()));

    expect(yield* capabilitiesOf(withPreview)).toEqual([
      "orchestration",
      "preview",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withoutPreview)).toEqual([
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withDevice)).toEqual([
      "device",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
  }),
);

it.effect("builds MCP endpoints from the bound server host", () =>
  Effect.gen(function* () {
    const cases = [
      ["100.64.0.40", "http://100.64.0.40:43123/mcp"],
      ["0.0.0.0", "http://127.0.0.1:43123/mcp"],
      ["::", "http://127.0.0.1:43123/mcp"],
      ["::1", "http://[::1]:43123/mcp"],
      ["127.0.0.1", "http://127.0.0.1:43123/mcp"],
    ] as const;

    for (const [hostname, expectedEndpoint] of cases) {
      const registry = yield* makeRegistry(() => 1_000, makeFakeHttpServer(hostname));
      const issued = yield* registry.issue({
        threadId: ThreadId.make(`thread-${hostname}`),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      expect(issued.config.endpoint).toBe(expectedEndpoint);
    }
  }),
);

it.effect("expires credentials once their session stops showing signs of life", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-2"),
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect("keeps a credential alive across turns that never touch an MCP tool", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-3");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    for (let turn = 0; turn < 10; turn += 1) {
      timestamp += 99;
      yield* registry.touch(threadId);
    }

    expect((yield* registry.resolve(token))?.thread.threadId).toBe(threadId);
  }),
);

it.effect("does not keep credentials of other threads alive", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-4"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    timestamp += 99;
    yield* registry.touch(ThreadId.make("thread-unrelated"));
    timestamp += 2;

    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

const persistenceTest = <E>(
  test: (secretsDir: string, fs: FileSystem.FileSystem, filePath: string) => Effect.Effect<void, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secretsDir = yield* fs.makeTempDirectoryScoped({ prefix: "mcp-registry-test-" });
      yield* test(secretsDir, fs, path.join(secretsDir, "mcp-sessions.json"));
    }),
  ).pipe(Effect.provide(NodeServices.layer));

it.effect(
  "restores hashed credentials, owner scope and capabilities after a rebuild with mode 0600",
  () =>
    persistenceTest((directory, fs, filePath) =>
      Effect.gen(function* () {
        const registry = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
        const issued = yield* registry.issue({
          threadId: ThreadId.make("persisted-thread"),
          providerInstanceId: ProviderInstanceId.make("claude"),
          capabilities: new Set(["device"]),
        });
        const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
        const contents = yield* fs.readFileString(filePath);
        // Boolean assertions avoid exposing credentials in a failed assertion diff.
        expect(contents.includes(token)).toBe(false);
        expect(contents.includes(issued.config.authorizationHeader)).toBe(false);
        expect((yield* fs.stat(filePath)).mode & 0o777).toBe(0o600);
        const rebuilt = yield* makeRegistry(() => 1_050, fakeHttpServer, directory);
        const resolved = yield* rebuilt.resolve(token);
        expect(resolved).toEqual(yield* registry.resolve(token));
        expect(resolved?.thread.providerSessionId).toBe(issued.config.providerSessionId);
        expect(resolved?.capabilities.has("preview")).toBe(false);
        expect(resolved?.capabilities.has("device")).toBe(true);
      }),
    ),
);

it.effect("persists all revocation paths across rebuilds", () =>
  persistenceTest((directory) =>
    Effect.gen(function* () {
      for (const kind of ["thread", "provider", "all"] as const) {
        const registry = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
        const threadId = ThreadId.make(`revoke-${kind}`);
        const issued = yield* registry.issue({
          threadId,
          providerInstanceId: ProviderInstanceId.make("claude"),
        });
        const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
        yield* kind === "thread"
          ? registry.revokeThread(threadId)
          : kind === "provider"
            ? registry.revokeProviderSession(issued.config.providerSessionId)
            : registry.revokeAll;
        const rebuilt = yield* makeRegistry(() => 1_001, fakeHttpServer, directory);
        expect((yield* rebuilt.resolve(token)) === undefined).toBe(true);
      }
    }),
  ),
);

it.effect("prunes expired credentials at startup and does not resurrect them", () =>
  persistenceTest((directory, fs, filePath) =>
    Effect.gen(function* () {
      const registry = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
      const issued = yield* registry.issue({
        threadId: ThreadId.make("expired"),
        providerInstanceId: ProviderInstanceId.make("claude"),
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
      const rebuilt = yield* makeRegistry(() => 1_101, fakeHttpServer, directory);
      expect((yield* rebuilt.resolve(token)) === undefined).toBe(true);
      expect(JSON.parse(yield* fs.readFileString(filePath)).records).toEqual([]);
      const earlierClock = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
      expect((yield* earlierClock.resolve(token)) === undefined).toBe(true);
    }),
  ),
);

it.effect("persists liveness from both touch and resolve", () =>
  persistenceTest((directory) =>
    Effect.gen(function* () {
      let timestamp = 1_000;
      const registry = yield* makeRegistry(() => timestamp, fakeHttpServer, directory);
      const threadId = ThreadId.make("alive");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("claude"),
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
      timestamp = 1_099;
      yield* registry.touch(threadId);
      const rebuilt = yield* makeRegistry(() => timestamp, fakeHttpServer, directory);
      timestamp = 1_198;
      expect((yield* rebuilt.resolve(token)) !== undefined).toBe(true);
      timestamp = 1_297;
      const rebuiltAgain = yield* makeRegistry(() => timestamp, fakeHttpServer, directory);
      expect((yield* rebuiltAgain.resolve(token)) !== undefined).toBe(true);
    }),
  ),
);

it.effect("starts empty for corrupt JSON and invalid persisted records", () =>
  persistenceTest((directory, fs, filePath) =>
    Effect.gen(function* () {
      for (const contents of ["{broken", JSON.stringify({ version: 1, records: [{}] })]) {
        const before = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
        const previous = yield* before.issue({
          threadId: ThreadId.make("before-corruption"),
          providerInstanceId: ProviderInstanceId.make("claude"),
        });
        const previousToken = previous.config.authorizationHeader.replace(/^Bearer\s+/, "");
        yield* fs.writeFileString(filePath, contents);
        const registry = yield* makeRegistry(() => 1_000, fakeHttpServer, directory);
        expect((yield* registry.resolve(previousToken)) === undefined).toBe(true);
        const issued = yield* registry.issue({
          threadId: ThreadId.make("after-corruption"),
          providerInstanceId: ProviderInstanceId.make("claude"),
        });
        const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
        const rebuilt = yield* makeRegistry(() => 1_001, fakeHttpServer, directory);
        expect((yield* rebuilt.resolve(token)) !== undefined).toBe(true);
      }
    }),
  ),
);

it.effect("only a trusted touch restores an expired token with its original scope", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-idle");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const scope = yield* registry.resolve(token);
    expect(scope).toBeDefined();

    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
    const otherThreadId = ThreadId.make("thread-active");
    const other = yield* registry.issue({
      threadId: otherThreadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    yield* registry.touch(otherThreadId);
    expect(
      (yield* registry.resolve(other.config.authorizationHeader.replace(/^Bearer\s+/, "")))?.thread
        .threadId,
    ).toBe(otherThreadId);
    expect(yield* registry.resolve("unknown-token")).toBeUndefined();
    expect(yield* registry.resolve(token)).toBeUndefined();

    yield* registry.touch(threadId);
    expect(yield* registry.resolve(token)).toEqual(scope);
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect.each(["provider-session", "thread", "all"] as const)(
  "never restores an expired token after %s revocation",
  (revocation) =>
    Effect.gen(function* () {
      let timestamp = 1_000;
      const registry = yield* makeRegistry(() => timestamp);
      const threadId = ThreadId.make("thread-revoked");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

      timestamp += 101;
      yield* {
        "provider-session": registry.revokeProviderSession(issued.config.providerSessionId),
        thread: registry.revokeThread(threadId),
        all: registry.revokeAll,
      }[revocation];
      yield* registry.touch(threadId);
      expect(yield* registry.resolve(token)).toBeUndefined();
    }),
);
