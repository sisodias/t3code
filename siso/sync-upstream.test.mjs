import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  chmodSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import assert from "node:assert/strict";

const source = fileURLToPath(new URL("./sync-upstream.sh", import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), ".siso-ephemeral-updater-publication-"));
mkdirSync(root, { recursive: true });
const mock = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const args = process.argv.slice(2), command = path.basename(process.argv[1]);
const root = process.env.PROOF_ROOT, scenario = process.env.PROOF_SCENARIO;
fs.appendFileSync(path.join(root,'trace.jsonl'), JSON.stringify({command,args})+'\\n');
const exists = name => fs.existsSync(path.join(root,name));
const mark = name => fs.writeFileSync(path.join(root,name),'1');
const print = text => process.stdout.write(text+'\\n');
if(command === 'heavy') { if(args[0] === '--')args.shift(); const r=cp.spawnSync(args.shift(),args,{stdio:'inherit'});process.exit(r.status ?? 1); }
if(command === 'git') {
 if(args[0] === 'status') process.exit(0);
 if(args[0] === 'rev-list') {print(scenario === 'missing-release' || scenario === 'up-to-date' ? '0':'1');process.exit(0);}
 if(args[0] === 'rev-parse') {
  if(args.includes('HEAD^{tree}'))print('checked-tree');
  else if(args.includes('origin/main^{tree}'))print(scenario === 'changed-main'?'other-tree':'checked-tree');
  else if(args.some(x=>x.startsWith('--short')))print(exists('merged')?'bbbbbbbb':'aaaaaaaa');
  else if(args.includes('origin/main'))print(exists('origin-merged')?'b'.repeat(40):'a'.repeat(40));
  else print(exists('merged')?'b'.repeat(40):'a'.repeat(40));
  process.exit(0);
 }
 if(args[0] === 'merge' && args.includes('upstream/main')) {
  if(scenario === 'conflict')process.exit(9);mark('merged');
 }
 if(args[0] === 'push' && scenario === 'push-rejected')process.exit(10);
 process.exit(0);
}
if(command === 'pnpm') {
 if(scenario === 'build-failed')process.exit(11);
 if(args.includes('deploy'))fs.mkdirSync(path.join(args.at(-1),'dist'),{recursive:true});
 process.exit(0);
}
if(command === 'gh') {
 if(args[0] === 'pr' && args[1] === 'create' && scenario === 'pr-failed')process.exit(12);
 if(args[0] === 'pr' && args[1] === 'merge') {if(scenario === 'merge-failed')process.exit(13);mark('origin-merged');}
 if(args[0] === 'release' && args[1] === 'view')process.exit(scenario === 'up-to-date'?0:1);
 if(args[0] === 'release' && args[1] === 'create' && scenario === 'publish-failed')process.exit(14);
 process.exit(0);
}
if(command === 'release.sh')process.exit(15);
process.exit(0);
`;

const receipts = [];
for (const scenario of [
  "push-rejected",
  "pr-failed",
  "merge-failed",
  "changed-main",
  "publish-failed",
  "build-failed",
  "conflict",
  "missing-release",
  "up-to-date",
  "success",
]) {
  const fixture = path.join(root, scenario);
  assert.equal(spawnSync("/bin/test", ["-e", fixture]).status, 1, "Use a fresh proof directory");
  for (const directory of ["siso", "bin", "apps/web/dist", "apps/server", "node_modules/.bin"])
    mkdirSync(path.join(fixture, directory), { recursive: true });
  copyFileSync(source, path.join(fixture, "siso/sync-upstream.sh"));
  for (const name of ["git", "gh", "heavy", "pnpm", "rsync"]) {
    const file = path.join(fixture, "bin", name);
    writeFileSync(file, mock);
    chmodSync(file, 0o700);
  }
  for (const name of ["node_modules/.bin/vp", "siso/release.sh"]) {
    const file = path.join(fixture, name);
    writeFileSync(file, mock);
    chmodSync(file, 0o700);
  }
  const run = spawnSync("/bin/zsh", ["siso/sync-upstream.sh"], {
    cwd: fixture,
    env: {
      ...process.env,
      PROOF_ROOT: fixture,
      PROOF_SCENARIO: scenario,
      SISO_SYNC_PATH: path.join(fixture, "bin") + ":/usr/bin:/bin",
      SISO_SYNC_LOG: path.join(fixture, "sync.log"),
      SISO_SYNC_INBOX: path.join(fixture, "inbox.log"),
    },
    encoding: "utf8",
    timeout: 15000,
  });
  const trace = readFileSync(path.join(fixture, "trace.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const releases = trace.filter(
    (item) => item.command === "gh" && item.args[0] === "release" && item.args[1] === "create",
  );
  const successful = ["success", "up-to-date"].includes(scenario);
  assert.equal(run.status === 0, successful, scenario + ": " + run.stdout + run.stderr);
  assert.equal(
    releases.length,
    ["success", "publish-failed"].includes(scenario) ? 1 : 0,
    scenario + " release attempts",
  );
  assert.ok(
    !trace.some((item) => item.command === "git" && ["reset", "clean"].includes(item.args[0])),
  );
  if (scenario === "success") {
    const release = releases[0];
    assert.equal(release.args[release.args.indexOf("--target") + 1], "b".repeat(40));
    assert.match(run.stdout, /published laptop-bbbbbbbb/);
  } else if (!successful)
    assert.doesNotMatch(run.stdout, /published laptop-|^.*merged 1 T3 commits/m);
  writeFileSync(path.join(fixture, "result.txt"), run.stdout + run.stderr);
  receipts.push({ scenario, status: run.status, releaseAttempts: releases.length, passed: true });
}
const receipt = {
  source,
  sourceSha256: createHash("sha256").update(readFileSync(source)).digest("hex"),
  scope:
    "Actual sync script with isolated fake Git, build and GitHub commands; no real repository or release mutation",
  receipts,
};
writeFileSync(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(
  JSON.stringify({
    passed: receipts.length,
    total: receipts.length,
    receipt: path.join(root, "receipt.json"),
  }),
);
