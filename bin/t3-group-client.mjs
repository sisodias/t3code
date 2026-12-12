// Use the same client and short-lived authorization as "t3 thread list".
// Only group membership and pins are writable through this client.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Read the current shelf before writing. Pinning a settled or snoozed thread
// promotes it into the inbox, so never infer its state from the previous scan.
export function* applyJobs(jobs, lookup, change) {
  const done = [];
  for (const job of jobs) {
    const { threadId, projectId, group, action = "group" } = job;
    const read = function* () {
      const row = yield* lookup(job);
      if (!row || row.projectId !== projectId || row.snoozed ||
          row.settled !== (action === "flatten")) return null;
      return row;
    };
    const row = yield* read();
    if (!row) continue;
    const same = row.group?.id === group.id;
    if (action === "flatten") {
      if (same && !(yield* change("t3_thread_group", { threadId, action: "ungroup" }))) continue;
    } else if (action === "pin" || action === "raise") {
      if (!same || row.pinned !== (action === "raise")) continue;
      if (row.pinned) {
        if (!(yield* change("t3_thread_organize", { threadId, action: "unpin" }))) continue;
        const current = yield* read();
        if (current?.group?.id !== group.id || current.pinned) continue;
      }
      if (!(yield* change("t3_thread_organize", { threadId, action: "pin" }))) continue;
    } else if (!row.group && (action === "group" || action === "restore")) {
      if (!(yield* change("t3_thread_group", { threadId, action: "group", group }))) continue;
    }
    done.push(threadId);
  }
  return done;
}

async function run() {
  const jobs = JSON.parse(readFileSync(0, "utf8"));
  const fromServer = createRequire(join(process.argv[2], "package.json"));
  const load = (module) => import(pathToFileURL(fromServer.resolve(module)).href);
  const { withThreadTools } = await load("./src/cli/thread.ts");
  const Services = await load("@effect/platform-node/NodeServices");
  const Crypto = await load("@effect/platform-node/NodeCrypto");
  const Net = await load("../../packages/shared/src/Net.ts");
  const Effect = await load("effect/Effect");
  const Layer = await load("effect/Layer");
  const Schema = await load("effect/Schema");
  const Option = await load("effect/Option");
  const { Command } = await load("effect/cli");
  const group = Schema.Struct({ id: Schema.String, name: Schema.String });
  const page = Schema.Struct({
    nextCursor: Schema.NullOr(Schema.Number),
    threads: Schema.Array(Schema.Struct({
      threadId: Schema.String,
      projectId: Schema.String,
      settled: Schema.Boolean,
      pinned: Schema.Boolean,
      snoozed: Schema.Boolean,
      group: Schema.optional(Schema.NullOr(group)),
    })),
  });
  const result = Schema.Struct({ sequence: Schema.Number });
  const done = [];
  const command = Command.make("group-threads", {}, () =>
    withThreadTools(
      { baseDir: Option.some(process.argv[3]), json: true, clientLabel: "SISO thread groups" },
      (tools) => Effect.gen(function* () {
        const names = new Map();
        const lookup = function* (job) {
          const settled = job.action === "flatten";
          const scope = settled ? { projectId: job.projectId } : { allProjects: true };
          let cursor = 0;
          do {
            const data = yield* tools.call("t3_thread_list",
              { ...scope, includeSubagents: false, settled, cursor, limit: 100 }, page);
            for (const thread of data.threads) {
              if (thread.group) names.set(thread.group.id, thread.group.name);
            }
            const match = data.threads.find((t) => t.threadId === job.threadId);
            if (match) return match;
            cursor = data.nextCursor;
          } while (cursor !== null);
        };

        const change = function* (tool, args) {
          if (args.group && names.has(args.group.id)) {
            args.group = { ...args.group, name: names.get(args.group.id) };
          }
          return Option.isSome(yield* tools.call(tool, args, result).pipe(Effect.option));
        };
        done.push(...(yield* applyJobs(jobs, lookup, change)));
      }),
    ),
  );
  await Effect.runPromise(Command.runWith(command, { version: "1" })([]).pipe(
    Effect.provide(Layer.mergeAll(Services.layer, Crypto.layer, Net.layer)),
  ));
  process.stdout.write(JSON.stringify(done));
}

if (import.meta.main) run().catch(() => {
  // No raw RPC failures or session data in the journal.
  process.exitCode = 1;
});
