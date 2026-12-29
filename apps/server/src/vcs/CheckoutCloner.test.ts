// oxlint-disable effecttsgo/node-builtin-import -- Tests inspect real directory trees and symlink targets.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import * as CheckoutCloner from "./CheckoutCloner.ts";

const withTempDir = <A, E, R>(fn: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-checkout-cloner-"))),
    fn,
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );

describe("CheckoutCloner", () => {
  it.effect("attempts cp -a --reflink=auto first and falls back to cp -a cleanly", () =>
    withTempDir((dir) =>
      Effect.gen(function* () {
        const source = NodePath.join(dir, "src");
        const destination = NodePath.join(dir, "dst");
        NodeFS.mkdirSync(source);
        NodeFS.writeFileSync(NodePath.join(source, "file.txt"), "hello\n");

        const calls: Array<ReadonlyArray<string>> = [];
        const cloner = CheckoutCloner.makeLinuxCheckoutCloner({
          runCp: async (args) => {
            calls.push(args);
            if (args.includes("--reflink=auto")) {
              // Simulate a partial copy left behind before failing.
              NodeFS.mkdirSync(destination, { recursive: true });
              NodeFS.writeFileSync(NodePath.join(destination, "partial"), "x");
              throw new Error("reflink not supported");
            }
            // Fallback must run against a clean destination.
            assert.isFalse(NodeFS.existsSync(destination));
            NodeFS.cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
          },
        });

        yield* cloner(source, destination);
        assert.deepStrictEqual(calls, [
          ["-a", "--reflink=auto", "--", source, destination],
          ["-a", "--", source, destination],
        ]);
        assert.equal(NodeFS.readFileSync(NodePath.join(destination, "file.txt"), "utf8"), "hello\n");
      }),
    ),
  );

  it.effect("cleans up partial destination and fails with CheckoutCloneError when both fail", () =>
    withTempDir((dir) =>
      Effect.gen(function* () {
        const source = NodePath.join(dir, "src");
        const destination = NodePath.join(dir, "dst");
        NodeFS.mkdirSync(source);

        const cloner = CheckoutCloner.makeLinuxCheckoutCloner({
          runCp: async () => {
            NodeFS.mkdirSync(destination, { recursive: true });
            NodeFS.writeFileSync(NodePath.join(destination, "partial"), "x");
            throw new Error("disk full");
          },
        });

        const exit = yield* Effect.exit(cloner(source, destination));
        assert.isTrue(Exit.isFailure(exit));
        assert.isFalse(NodeFS.existsSync(destination));
      }),
    ),
  );

  it.effect("refuses to clone when destination already exists without mutating either tree", () =>
    withTempDir((dir) =>
      Effect.gen(function* () {
        const source = NodePath.join(dir, "src");
        const destination = NodePath.join(dir, "dst");
        NodeFS.mkdirSync(source);
        NodeFS.writeFileSync(NodePath.join(source, "src.txt"), "source\n");
        NodeFS.mkdirSync(destination);
        NodeFS.writeFileSync(NodePath.join(destination, "dst.txt"), "existing\n");

        let called = false;
        const cloner = CheckoutCloner.makeLinuxCheckoutCloner({
          runCp: async () => {
            called = true;
          },
        });

        const exit = yield* Effect.exit(cloner(source, destination));
        assert.isTrue(Exit.isFailure(exit));
        assert.isFalse(called);
        assert.deepStrictEqual(NodeFS.readdirSync(source), ["src.txt"]);
        assert.deepStrictEqual(NodeFS.readdirSync(destination), ["dst.txt"]);
      }),
    ),
  );

  it.effect("provides a cloner on darwin and linux, and undefined on win32", () =>
    Effect.gen(function* () {
      const darwin = yield* CheckoutCloner.CheckoutCloner.pipe(
        Effect.provide(CheckoutCloner.layer),
        Effect.provideService(HostProcess.Platform, "darwin"),
      );
      const linux = yield* CheckoutCloner.CheckoutCloner.pipe(
        Effect.provide(CheckoutCloner.layer),
        Effect.provideService(HostProcess.Platform, "linux"),
      );
      const win32 = yield* CheckoutCloner.CheckoutCloner.pipe(
        Effect.provide(CheckoutCloner.layer),
        Effect.provideService(HostProcess.Platform, "win32"),
      );

      assert.isDefined(darwin);
      assert.isDefined(linux);
      assert.isUndefined(win32);
    }),
  );

  it.effect.skipIf(process.platform !== "linux")(
    "clones files, modes, and symlinks without escaping or mutating source on Linux",
    () =>
      withTempDir((dir) =>
        Effect.gen(function* () {
          const source = NodePath.join(dir, "src");
          const destination = NodePath.join(dir, "dst");
          NodeFS.mkdirSync(NodePath.join(source, "bin"), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(source, "data.txt"), "original\n");
          NodeFS.writeFileSync(NodePath.join(source, "bin", "run.sh"), "#!/bin/sh\n", {
            mode: 0o755,
          });
          NodeFS.symlinkSync("../data.txt", NodePath.join(source, "bin", "link.txt"));

          const cloner = CheckoutCloner.makeLinuxCheckoutCloner();
          yield* cloner(source, destination);

          const clonedLink = NodePath.join(destination, "bin", "link.txt");
          assert.isTrue(NodeFS.lstatSync(clonedLink).isSymbolicLink());
          assert.equal(NodeFS.readlinkSync(clonedLink), "../data.txt");
          assert.equal(
            NodeFS.statSync(NodePath.join(destination, "bin", "run.sh")).mode & 0o111,
            0o111,
          );

          // Mutating the clone must never touch the source tree.
          NodeFS.writeFileSync(NodePath.join(destination, "data.txt"), "modified\n");
          assert.equal(NodeFS.readFileSync(NodePath.join(source, "data.txt"), "utf8"), "original\n");
        }),
      ),
  );
});
