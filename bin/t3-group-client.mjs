// Use the same client and short-lived authorization as "t3 thread list".
// This program accepts only group assignments, never arbitrary MCP commands.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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
      group: Schema.optional(Schema.NullOr(group)),
    })),
  });
  const result = Schema.Struct({ sequence: Schema.Number });
  const done = [];
  const command = Command.make("group-threads", {}, () =>
    withThreadTools(
      { baseDir: Option.some(process.argv[3]), json: true, clientLabel: "SISO thread groups" },
      (tools) => Effect.gen(function* () {
        const live = new Map();
        const names = new Map();
        let cursor = 0;
        do {
          const data = yield* tools.call("t3_thread_list",
            { allProjects: true, includeSubagents: false, settled: false, cursor, limit: 100 }, page);
          for (const thread of data.threads) {
            live.set(thread.threadId, thread);
            if (thread.group) names.set(thread.group.id, thread.group.name);
          }
          cursor = data.nextCursor;
        } while (cursor !== null && jobs.some((job) => !live.has(job.threadId)));

        for (const job of jobs) {
          const thread = live.get(job.threadId);
          if (!thread || thread.group || thread.projectId !== job.projectId) {
            done.push(job.threadId);
            continue;
          }
          const { id, name } = job.group;
          const write = yield* tools.call("t3_thread_group", {
            threadId: job.threadId, action: "group", group: { id, name: names.get(id) ?? name },
          }, result).pipe(Effect.option);
          if (Option.isSome(write)) done.push(job.threadId);
        }
      }),
    ),
  );
  await Effect.runPromise(Command.runWith(command, { version: "1" })([]).pipe(
    Effect.provide(Layer.mergeAll(Services.layer, Crypto.layer, Net.layer)),
  ));
  process.stdout.write(JSON.stringify(done));
}

run().catch(() => {
  // No raw RPC failures or session data in the journal.
  process.exitCode = 1;
});
