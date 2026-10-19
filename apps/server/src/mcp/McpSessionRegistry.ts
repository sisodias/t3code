import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";

export interface McpCredentialRequest {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  /**
   * When false, the credential is minted without the "preview" capability so
   * the user's choice to withhold agent browser access holds everywhere the
   * token is honored (#7083). Defaults to full access.
   */
  readonly browserToolsAvailable?: boolean;
  readonly capabilities?: ReadonlySet<McpInvocationContext.McpCapability>;
}

export interface McpIssuedCredential {
  readonly config: McpProviderSession.McpProviderSessionConfig;
}

export interface McpSessionRegistryShape {
  readonly issue: (request: McpCredentialRequest) => Effect.Effect<McpIssuedCredential>;
  readonly resolve: (
    rawToken: string,
  ) => Effect.Effect<McpInvocationContext.McpThreadInvocationScope | undefined>;
  readonly touch: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeProviderSession: (providerSessionId: string) => Effect.Effect<void>;
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeAll: Effect.Effect<void>;
}

export class McpSessionRegistry extends Context.Service<
  McpSessionRegistry,
  McpSessionRegistryShape
>()("t3/mcp/McpSessionRegistry") {}

interface CredentialRecord {
  readonly tokenHash: string;
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly expiresAt: number;
}

const PersistedRegistry = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    records: Schema.Array(
      Schema.Struct({
        tokenHash: Schema.String,
        expiresAt: Schema.Number,
        scope: Schema.Struct({
          environmentId: Schema.String,
          requestNamespace: Schema.String,
          thread: Schema.Struct({
            threadId: Schema.String,
            providerSessionId: Schema.String,
            providerInstanceId: Schema.String,
          }),
          capabilities: Schema.Array(
            Schema.Literals(["preview", "orchestration", "worktree", "device", "pull-requests"]),
          ),
          issuedAt: Schema.Number,
        }),
      }),
    ),
  }),
);

const encodePersistedRegistry = Schema.encodeEffect(PersistedRegistry);
const decodePersistedRegistry = Schema.decodeUnknownEffect(PersistedRegistry);

interface RegistryState {
  readonly records: ReadonlyMap<string, CredentialRecord>;
}

export interface McpSessionRegistryOptions {
  readonly secretsDir?: string;
  readonly livenessWindowMs?: number;
  readonly now?: () => number;
}

/**
 * The bound matters because `/mcp` is mounted outside the environment auth
 * stack and is reachable on whatever host the server binds to, so this token is
 * the only thing guarding the `t3-code` toolkits on a remote-reachable server.
 */
const DEFAULT_LIVENESS_WINDOW_MS = 24 * 60 * 60 * 1_000;

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const tokenFromBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

const getHttpMcpEndpointHost = (address: NetAddress.IpAddress): string =>
  NetAddress.isUnspecified(address)
    ? "127.0.0.1"
    : NetAddress.formatUrlHostString(NetAddress.formatIp(address));

const makeWithOptions = Effect.fn("McpSessionRegistry.make")(function* (
  options: McpSessionRegistryOptions = {},
) {
  const crypto = yield* Crypto.Crypto;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const httpServer = yield* HttpServer.HttpServer;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath =
    options.secretsDir === undefined
      ? undefined
      : path.join(options.secretsDir, "mcp-sessions.json");
  const currentTimeMillis = options.now ? Effect.sync(options.now) : Clock.currentTimeMillis;
  const livenessWindowMs = options.livenessWindowMs ?? DEFAULT_LIVENESS_WINDOW_MS;
  const persist = (records: ReadonlyMap<string, CredentialRecord>) =>
    filePath === undefined
      ? Effect.void
      : Effect.scoped(
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.dirname(filePath), { recursive: true, mode: 0o700 });
            const directory = yield* fs.makeTempDirectoryScoped({
              directory: path.dirname(filePath),
              prefix: "mcp-sessions-",
            });
            const temporaryPath = path.join(directory, "records.json");
            yield* fs.writeFileString(
              temporaryPath,
              yield* encodePersistedRegistry({
                version: 1,
                records: Array.from(records.values(), (record) => ({
                  ...record,
                  scope: { ...record.scope, capabilities: [...record.scope.capabilities] },
                })),
              }),
              { mode: 0o600, flag: "wx" },
            );
            yield* fs.chmod(temporaryPath, 0o600);
            yield* fs.rename(temporaryPath, filePath);
          }),
        ).pipe(Effect.orDie);

  const loaded =
    filePath === undefined
      ? []
      : yield* fs.readFileString(filePath).pipe(
          Effect.flatMap(decodePersistedRegistry),
          Effect.map((data) => data.records),
          Effect.catch(() =>
            Effect.logWarning("MCP session registry could not be loaded; starting empty").pipe(
              Effect.as([]),
            ),
          ),
        );
  const timestamp = yield* currentTimeMillis;
  const records = new Map<string, CredentialRecord>();
  for (const record of loaded) {
    if (
      record.scope.environmentId !== environmentId ||
      !Number.isFinite(record.expiresAt) ||
      record.expiresAt < timestamp ||
      !/^[a-f0-9]{64}$/.test(record.tokenHash)
    )
      continue;
    records.set(record.tokenHash, {
      tokenHash: record.tokenHash,
      expiresAt: record.expiresAt,
      scope: {
        ...record.scope,
        environmentId,
        thread: {
          ...record.scope.thread,
          threadId: ThreadId.make(record.scope.thread.threadId),
          providerInstanceId: ProviderInstanceId.make(record.scope.thread.providerInstanceId),
        },
        client: undefined,
        capabilities: new Set(record.scope.capabilities),
      },
    });
  }
  // Prune on disk too, so a later clock adjustment cannot revive an expired credential.
  if (loaded.length !== records.size) {
    yield* persist(records).pipe(
      Effect.catchDefect(() =>
        Effect.logWarning("MCP session registry could not persist startup pruning"),
      ),
    );
  }
  const state = yield* SynchronizedRef.make<RegistryState>({ records });
  const save = (records: ReadonlyMap<string, CredentialRecord>) =>
    persist(records).pipe(Effect.as({ records }));

  const endpoint = NetAddress.isInetAddress(httpServer.address)
    ? `http://${getHttpMcpEndpointHost(httpServer.address.address)}:${httpServer.address.port}/mcp`
    : "http://127.0.0.1/mcp";

  const hashToken = (token: string) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(token))
      .pipe(Effect.map(bytesToHex), Effect.orDie);

  const pruneDead = (records: ReadonlyMap<string, CredentialRecord>, timestamp: number) => {
    const next = new Map(Array.from(records).filter(([, record]) => timestamp <= record.expiresAt));
    return next.size === records.size ? records : next;
  };

  const issue: McpSessionRegistryShape["issue"] = Effect.fn("McpSessionRegistry.issue")(
    function* (request) {
      const issuedAt = yield* currentTimeMillis;
      const providerSessionId = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
      const rawToken = yield* crypto.randomBytes(32).pipe(Effect.map(tokenFromBytes), Effect.orDie);
      const tokenHash = yield* hashToken(rawToken);
      const browserToolsAvailable = request.browserToolsAvailable ?? true;
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: providerSessionId,
        thread: {
          threadId: ThreadId.make(request.threadId),
          providerSessionId,
          providerInstanceId: ProviderInstanceId.make(request.providerInstanceId),
        },
        client: undefined,
        capabilities: new Set<McpInvocationContext.McpCapability>([
          "orchestration",
          "worktree",
          "pull-requests",
          ...(request.capabilities ?? (browserToolsAvailable ? (["preview"] as const) : [])),
        ]),
        issuedAt,
      };
      yield* SynchronizedRef.updateEffect(state, ({ records }) => {
        const next = new Map(pruneDead(records, issuedAt));
        next.set(tokenHash, { tokenHash, scope, expiresAt: issuedAt + livenessWindowMs });
        return save(next);
      }).pipe(Effect.uninterruptible);
      return {
        config: {
          environmentId,
          threadId: scope.thread.threadId,
          providerSessionId,
          providerInstanceId: scope.thread.providerInstanceId,
          endpoint,
          authorizationHeader: `Bearer ${rawToken}`,
          browserToolsAvailable: scope.capabilities.has("preview"),
          capabilities: scope.capabilities,
        },
      };
    },
  );

  const resolve: McpSessionRegistryShape["resolve"] = Effect.fn("McpSessionRegistry.resolve")(
    function* (rawToken) {
      if (rawToken.length === 0) return undefined;
      const tokenHash = yield* hashToken(rawToken);
      const timestamp = yield* currentTimeMillis;
      return yield* SynchronizedRef.modifyEffect(state, ({ records }) => {
        const current = pruneDead(records, timestamp);
        const record = current.get(tokenHash);
        if (!record)
          return (current === records ? Effect.succeed({ records }) : save(current)).pipe(
            Effect.map((state) => [undefined, state] as const),
          );
        const next = new Map(current);
        next.set(tokenHash, { ...record, expiresAt: timestamp + livenessWindowMs });
        return save(next).pipe(Effect.map((state) => [record.scope, state] as const));
      }).pipe(Effect.uninterruptible);
    },
  );

  const touch: McpSessionRegistryShape["touch"] = Effect.fn("McpSessionRegistry.touch")(
    function* (threadId) {
      const timestamp = yield* currentTimeMillis;
      yield* SynchronizedRef.updateEffect(state, ({ records }) => {
        const current = pruneDead(records, timestamp);
        const next = new Map(current);
        for (const [tokenHash, record] of current) {
          if (record.scope.thread.threadId === threadId) {
            next.set(tokenHash, { ...record, expiresAt: timestamp + livenessWindowMs });
          }
        }
        return save(next);
      }).pipe(Effect.uninterruptible);
    },
  );

  const revokeWhere = (predicate: (record: CredentialRecord) => boolean) =>
    SynchronizedRef.updateEffect(state, ({ records }) =>
      save(new Map(Array.from(records).filter(([, record]) => !predicate(record)))),
    ).pipe(Effect.uninterruptible);

  return McpSessionRegistry.of({
    issue,
    resolve,
    touch,
    revokeProviderSession: Effect.fn("McpSessionRegistry.revokeProviderSession")(
      function* (providerSessionId) {
        yield* revokeWhere((record) => record.scope.thread.providerSessionId === providerSessionId);
      },
    ),
    revokeThread: Effect.fn("McpSessionRegistry.revokeThread")(function* (threadId) {
      yield* revokeWhere((record) => record.scope.thread.threadId === threadId);
    }),
    revokeAll: revokeWhere(() => true),
  });
});

let activeMcpSessionRegistry: McpSessionRegistryShape | undefined;

const make = Effect.acquireRelease(
  Effect.gen(function* () {
    const { secretsDir } = yield* ServerConfig.ServerConfig;
    return yield* makeWithOptions({ secretsDir });
  }).pipe(
    Effect.tap((registry) =>
      Effect.sync(() => {
        activeMcpSessionRegistry = registry;
      }),
    ),
  ),
  (registry) =>
    Effect.sync(() => {
      if (activeMcpSessionRegistry === registry) {
        activeMcpSessionRegistry = undefined;
      }
    }),
);

export const layer = Layer.effect(McpSessionRegistry, make);

export const issueActiveMcpCredential = (
  request: McpCredentialRequest,
): Effect.Effect<McpIssuedCredential | undefined> =>
  activeMcpSessionRegistry
    ? activeMcpSessionRegistry
        .revokeThread(request.threadId)
        .pipe(Effect.andThen(activeMcpSessionRegistry.issue(request)))
    : Effect.undefined;

export const touchActiveMcpThread = (threadId: ThreadId): Effect.Effect<void> =>
  activeMcpSessionRegistry ? activeMcpSessionRegistry.touch(threadId) : Effect.void;

const revokeActiveMcpThread = (threadId: ThreadId): Effect.Effect<void> =>
  activeMcpSessionRegistry ? activeMcpSessionRegistry.revokeThread(threadId) : Effect.void;

const revokeAllActiveMcpCredentials = (): Effect.Effect<void> =>
  activeMcpSessionRegistry ? activeMcpSessionRegistry.revokeAll : Effect.void;

export const __testing = {
  make: makeWithOptions,
};
