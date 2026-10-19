// @effect-diagnostics nodeBuiltinImport:off -- real detached processes and a temp ledger, like the CLI they stand for.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  endLeftoverChildren,
  hostProcessOps,
  recordChild,
  sessionOfArgs,
} from "./providerChildren.ts";

/** A stand-in for a Claude CLI a dead server left behind: its own process group, its session in its argv. */
const spawnLeftover = (session: string) => {
  const child = NodeChildProcess.spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)", "--", "--resume", session],
    { detached: true, stdio: "ignore" },
  );
  const exited = new Promise<NodeJS.Signals | null>((resolve) =>
    child.once("exit", (_code, signal) => resolve(signal)),
  );
  return { pid: child.pid!, exited, child };
};

it("reads the session a Claude CLI opens or resumes", () => {
  assert.strictEqual(sessionOfArgs(["--verbose", "--session-id", "a1"]), "a1");
  assert.strictEqual(sessionOfArgs(["--resume", "b2", "--verbose"]), "b2");
  assert.strictEqual(sessionOfArgs(["--verbose"]), undefined);
});

it.live("a new server ends the CLI the last one left holding its session, and nothing else", () =>
  Effect.gen(function* () {
    const ledger = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), ".siso-ephemeral-provider-children-")),
      "l",
    );
    const leftover = spawnLeftover("40b0b646-left-by-the-old-server");
    // A pid reused by an unrelated process: the record's session is not in its argv.
    const stranger = spawnLeftover("some-other-session");
    recordChild(ledger, { pid: leftover.pid, session: "40b0b646-left-by-the-old-server" });
    recordChild(ledger, { pid: stranger.pid, session: "the-session-that-pid-once-held" });

    const ended = yield* endLeftoverChildren(ledger, hostProcessOps);

    assert.deepStrictEqual(
      ended.map((record) => record.pid),
      [leftover.pid],
    );
    assert.strictEqual(yield* Effect.promise(() => leftover.exited), "SIGTERM");
    assert.isTrue(hostProcessOps.isAlive(stranger.pid));
    assert.deepStrictEqual(NodeFS.existsSync(ledger) ? NodeFS.readdirSync(ledger) : [], []);
    stranger.child.kill("SIGKILL");
    yield* Effect.promise(() => stranger.exited);
  }),
);
