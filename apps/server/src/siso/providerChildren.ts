// @effect-diagnostics nodeBuiltinImport:off -- pid files and `ps`, synchronous like the other siso process receipts.
// @effect-diagnostics preferSchemaOverJson:off -- a two-field record this module writes itself.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/** SISO: a restart never leaves two Claude CLIs writing one session (Agent Zero, 19 Oct: the 13:11 laptop install left
    thread mcp:a390c88b's CLI running mid-turn under pid 1 while the new server resumed the same session in a second CLI;
    the old one's replies reached no thread). The CLI runs in its own process group (spawnClaudeProcessGroup) so a dying
    server does not take it along. Each one leaves a pid file here while it lives, and before the next server can open
    any session it ends the ones still holding theirs. The other providers stay in the server's group and die with it. */

const LEDGER_DIR = "provider-children";
const POLL = Duration.millis(100);
/** Five seconds for a CLI to end its turn on SIGTERM before SIGKILL. */
const GRACE_POLLS = 50;

export interface ProviderChildRecord {
  readonly pid: number;
  readonly session: string;
}

export interface ProcessOps {
  readonly isAlive: (pid: number) => boolean;
  /** The process's argv as one line, or undefined when it is gone. */
  readonly commandOf: (pid: number) => string | undefined;
  readonly signalGroup: (pid: number, signal: NodeJS.Signals) => void;
}

export const ledgerDir = (stateDir: string) => NodePath.join(stateDir, LEDGER_DIR);

/** The session a Claude CLI argv opens: `--session-id <id>` for a new one, `--resume <id>` for an old one. */
export const sessionOfArgs = (args: ReadonlyArray<string>): string | undefined => {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === "--session-id" || args[i] === "--resume") return args[i + 1];
  }
  return undefined;
};

export const recordChild = (dir: string, record: ProviderChildRecord) => {
  try {
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(NodePath.join(dir, `${record.pid}.json`), JSON.stringify(record), {
      mode: 0o600,
    });
  } catch {
    // Without its pid file the child is only unprotected against the next restart, as before.
  }
};

export const forgetChild = (dir: string, pid: number) => {
  try {
    NodeFS.rmSync(NodePath.join(dir, `${pid}.json`), { force: true });
  } catch {}
};

const readRecords = (dir: string): ReadonlyArray<ProviderChildRecord> => {
  let names: ReadonlyArray<string>;
  try {
    names = NodeFS.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const record = JSON.parse(
        NodeFS.readFileSync(NodePath.join(dir, name), "utf8"),
      ) as ProviderChildRecord;
      return Number.isSafeInteger(record.pid) && typeof record.session === "string" ? [record] : [];
    } catch {
      return [];
    }
  });
};

/** Ends every recorded child that is still alive and still holds its session (a reused pid does not), SIGTERM to its
    group first and SIGKILL after the grace. Clears the ledger. Returns the children it ended. */
export const endLeftoverChildren = Effect.fn("siso.endLeftoverChildren")(function* (
  dir: string,
  ops: ProcessOps,
) {
  const leftover = readRecords(dir).filter(
    (record) =>
      record.pid > 1 &&
      record.session.length > 0 &&
      ops.isAlive(record.pid) &&
      (ops.commandOf(record.pid)?.includes(record.session) ?? false),
  );
  const signal = (pid: number, sig: NodeJS.Signals) => {
    try {
      ops.signalGroup(pid, sig);
    } catch {}
  };
  for (const record of leftover) signal(record.pid, "SIGTERM");
  for (let waited = 0; waited < GRACE_POLLS && leftover.some((r) => ops.isAlive(r.pid)); waited++) {
    yield* Effect.sleep(POLL);
  }
  for (const record of leftover) if (ops.isAlive(record.pid)) signal(record.pid, "SIGKILL");
  for (const record of readRecords(dir)) forgetChild(dir, record.pid);
  if (leftover.length > 0) {
    yield* Effect.logWarning("siso: ended Claude CLIs a previous server left running", {
      children: leftover,
    });
  }
  return leftover;
});

export const hostProcessOps: ProcessOps = {
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  commandOf: (pid) => {
    try {
      return NodeChildProcess.execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return undefined;
    }
  },
  signalGroup: (pid, signal) => process.kill(-pid, signal),
};
