// oxlint-disable effecttsgo/node-builtin-import -- lstat distinguishes missing, dangling and real dependency directories.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { CheckoutCloner, CheckoutCloneError } from "./CheckoutCloner.ts";

const lockfiles = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

async function inspect(path: string) {
  try {
    return await NodeFSP.lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function fingerprint(root: string) {
  const lockHashes = [];
  for (const name of lockfiles) {
    const file = NodePath.join(root, name);
    const stat = await inspect(file);
    if (!stat) continue;
    if (!stat.isFile() || stat.size === 0) return undefined;
    lockHashes.push([
      name,
      NodeCrypto.createHash("sha256")
        .update(await NodeFSP.readFile(file))
        .digest("hex"),
    ]);
  }
  return lockHashes.length === 0 ? undefined : JSON.stringify(lockHashes);
}

export const hydrateDependencies = Effect.fn("Worktree.hydrateDependencies")(
  function* (sourceRoot: string, worktree: string) {
    const source = NodePath.join(sourceRoot, "node_modules");
    const destination = NodePath.join(worktree, "node_modules");
    const check = Effect.tryPromise({
      try: async () => {
        if (!(await inspect(source))?.isDirectory() || (await inspect(destination)))
          return undefined;
        const digest = await fingerprint(sourceRoot);
        return digest && digest === (await fingerprint(worktree)) ? digest : undefined;
      },
      catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
    });
    const digest = yield* check;
    if (digest === undefined) return;

    // Keep a failed or interrupted clone (including .pnpm and .cache) invisible to setup scripts.
    const fs = yield* FileSystem.FileSystem;
    const temporary = yield* fs.makeTempDirectoryScoped({
      directory: worktree,
      prefix: ".t3-deps-",
    });
    const stage = NodePath.join(temporary, "node_modules");
    const clone = yield* CheckoutCloner;
    if (clone !== undefined) {
      yield* Effect.uninterruptible(clone(source, stage));
    } else if ((yield* HostProcess.Platform) === "linux") {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const code = yield* spawner.exitCode(
        ChildProcess.make("cp", ["-a", "--reflink=always", "--", source, stage], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      );
      if (code !== 0) return yield* new CheckoutCloneError({ source, destination });
    } else {
      return yield* new CheckoutCloneError({ source, destination });
    }
    if ((yield* check) === digest) yield* fs.rename(stage, destination);
  },
  Effect.scoped,
  Effect.catch(() =>
    Effect.logWarning(
      "Copy-on-write dependency hydration unavailable. Leaving dependency setup to the project.",
    ),
  ),
);
