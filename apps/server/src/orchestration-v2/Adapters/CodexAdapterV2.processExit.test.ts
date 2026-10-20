import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CodexSettings, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as CodexAdapterV2 from "./CodexAdapterV2.ts";

const defaultCodexSettings = Schema.decodeSync(CodexSettings)({});

it.layer(NodeServices.layer)("CodexAdapterV2 native process exit", (it) => {
  it.effect.each(["before-initialize", "thread/start"] as const)(
    "marks the shared runtime exited when the production launcher exits 0 at %s",
    (exitAt) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-launch-" });
        const peerPath = `${home}/codex-peer.cjs`;
        const platform = yield* HostProcess.Platform;
        const binaryPath = platform === "win32" ? `${home}/codex-peer.cmd` : peerPath;
        // Exercise the production factory's argv, environment, and stdio without
        // loading a real Codex home, credentials, or the live SISO Code database.
        yield* fs.writeFileString(
          peerPath,
          `#!${process.execPath}
const assert = require("node:assert/strict");
const readline = require("node:readline");
assert.deepEqual(process.argv.slice(2), ["app-server", "-c", "thread_unload_delay_secs=0"]);
assert.equal(process.env.CODEX_HOME, ${JSON.stringify(home)});
assert.equal(process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, "T3 Code");
if (${JSON.stringify(exitAt)} === "before-initialize") process.exit(0);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    process.stdout.write(JSON.stringify({ id: message.id, result: {
      userAgent: "synthetic-codex", codexHome: process.env.CODEX_HOME,
      platformFamily: "unix", platformOs: "macos"
    } }) + "\\n");
  } else if (message.method === "thread/start") {
    process.exit(0);
  }
});
`,
        );
        yield* fs.chmod(peerPath, 0o700);
        if (binaryPath !== peerPath) {
          yield* fs.writeFileString(binaryPath, `@"${process.execPath}" "${peerPath}" %*\r\n`);
        }

        const context = yield* Layer.build(CodexAdapterV2.layerAppServerClientFactory).pipe(
          Effect.provideService(
            ProviderEventLoggers.ProviderEventLoggers,
            ProviderEventLoggers.NoOpProviderEventLoggers,
          ),
        );
        const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
          instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
          settings: { ...defaultCodexSettings, binaryPath, homePath: home },
          environment: {},
          clientFactory: yield* Effect.service(CodexAdapterV2.CodexAppServerClientFactory).pipe(
            Effect.provide(context),
          ),
          crypto: yield* Crypto.Crypto,
          fileSystem: fs,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          serverConfig: yield* Effect.service(ServerConfig.ServerConfig).pipe(
            Effect.provide(ServerConfig.layerTest(home, home)),
          ),
        });
        const threadId = ThreadId.make("thread-process-exit");
        const modelSelection = {
          instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
          model: "gpt-6.1-sol",
        };
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: home,
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-process-exit"),
          modelSelection,
          runtimePolicy,
        });
        assert.isDefined(runtime.exited);
        if (runtime.exited === undefined) return;
        if (exitAt === "thread/start") assert.isFalse(yield* runtime.exited);
        const error = yield* Effect.flip(
          runtime.ensureThread({ threadId, modelSelection, runtimePolicy }),
        );
        assert.equal(error._tag, "ProviderAdapterEnsureThreadError");
        assert.include(String(error.cause), "exited with code 0");
        assert.isTrue(yield* runtime.exited);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer)),
      ),
  );
});
