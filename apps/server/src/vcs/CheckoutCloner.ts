// oxlint-disable effecttsgo/node-builtin-import -- Linux CoW cloning invokes cp and checks destination existence via Node built-ins.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class CheckoutCloneError extends Schema.TaggedError<CheckoutCloneError>()(
  "CheckoutCloneError",
  {
    source: Schema.String,
    destination: Schema.String,
    errno: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not clone ${this.source} to ${this.destination}${this.errno === undefined ? "" : ` (errno ${this.errno})`}.`;
  }
}

/**
 * Copies a file or a whole folder copy-on-write in one call, sharing data blocks until either
 * copy changes. The destination must not exist. Undefined where the platform has no such call.
 */
export const CheckoutCloner = Context.Reference<
  ((source: string, destination: string) => Effect.Effect<void, CheckoutCloneError>) | undefined
>("t3/vcs/CheckoutCloner", { defaultValue: () => undefined });

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

const defaultRunCp = (args: ReadonlyArray<string>): Promise<void> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile("cp", args, { maxBuffer: 1024 * 1024 }, (error) => {
      if (error === null) resolve();
      else reject(error);
    });
  });

/**
 * Linux copy-on-write cloner using `cp -a --reflink=auto` (instant reflink extents on Btrfs/XFS,
 * preserving symlinks without dereferencing, modes, and mtimes). If `--reflink=auto` itself fails
 * (e.g. non-GNU `cp`), cleans up any partial destination and falls back to `cp -a`.
 */
export const makeLinuxCheckoutCloner = (options?: {
  readonly runCp?: (args: ReadonlyArray<string>) => Promise<void>;
}): ((source: string, destination: string) => Effect.Effect<void, CheckoutCloneError>) => {
  const runCp = options?.runCp ?? defaultRunCp;
  return Effect.fn("CheckoutCloner.reflink")(function* (source: string, destination: string) {
    const existing = yield* Effect.tryPromise({
      try: () =>
        NodeFSP.lstat(destination).then(
          () => true,
          (error: unknown) => {
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
            throw error;
          },
        ),
      catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
    });
    if (existing) {
      return yield* new CheckoutCloneError({
        source,
        destination,
        cause: new Error(`Destination already exists: ${destination}`),
      });
    }

    const cleanup = () =>
      NodeFSP.rm(destination, { recursive: true, force: true }).catch(() => undefined);

    yield* Effect.tryPromise({
      try: async () => {
        try {
          await runCp(["-a", "--reflink=auto", "--", source, destination]);
        } catch {
          await cleanup();
          try {
            await runCp(["-a", "--", source, destination]);
          } catch (fallbackCause) {
            await cleanup();
            throw fallbackCause;
          }
        }
      },
      catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
    });
  });
};

/**
 * macOS `clonefile(2)` and Linux `cp -a --reflink=auto` (with safe `cp -a` fallback);
 * elsewhere nothing.
 */
export const layer = Layer.effect(
  CheckoutCloner,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "linux") return makeLinuxCheckoutCloner();
    if (platform !== "darwin") return undefined;
    const loadClonefile = yield* Effect.cached(
      Effect.try({
        try: () => {
          const { DataType, load, open } = requireForFfi("ffi-rs") as typeof import("ffi-rs");
          open({ library: "t3-libsystem", path: "/usr/lib/libSystem.B.dylib" });
          return (source: string, destination: string) =>
            load({
              library: "t3-libsystem",
              funcName: "clonefile",
              retType: DataType.I32,
              paramsType: [DataType.String, DataType.String, DataType.I32],
              // CLONE_NOFOLLOW: clone a symlink itself rather than its target.
              paramsValue: [source, destination, 0x0001],
              errno: true,
              // A large folder takes hundreds of milliseconds; keep it off the event loop.
              runInNewThread: true,
            });
        },
        catch: (cause) =>
          new CheckoutCloneError({ source: "ffi-rs", destination: "clonefile", cause }),
      }),
    );
    return Effect.fn("CheckoutCloner.clonefile")(function* (source: string, destination: string) {
      const clonefile = yield* loadClonefile.pipe(
        Effect.mapError(
          (error) => new CheckoutCloneError({ source, destination, cause: error.cause }),
        ),
      );
      const result = yield* Effect.tryPromise({
        try: () => clonefile(source, destination),
        catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
      });
      // ffi-rs types the errno form as a union with the plain return value.
      if (typeof result === "number" || result.value !== 0) {
        return yield* new CheckoutCloneError({
          source,
          destination,
          ...(typeof result === "number" ? {} : { errno: result.errnoCode }),
        });
      }
    });
  }),
);
