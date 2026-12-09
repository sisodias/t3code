// @effect-diagnostics nodeBuiltinImport:off - CLI integration exercises the filesystem boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { lock } from "proper-lockfile";
import { vi } from "vite-plus/test";

import { cli } from "../binCli.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

vi.mock("node:fs", { spy: true });

// Windows chmod cannot force these directory or file permission failures.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, TestConsole.layer),
    ),
  );

const runCliIn = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.cwd();
      process.chdir(cwd);
      return previous;
    }),
    () => runCli(args),
    (previous) => Effect.sync(() => process.chdir(previous)),
  );

const makeBaseDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-theme-cli-"));

const settingsPathFor = (baseDir: string) => NodePath.join(baseDir, "userdata", "settings.json");

const NIGHTFALL_THEME_JSON = `${JSON.stringify({
  name: "Nightfall",
  appearance: "dark",
  canvas: "#1a1b26",
  accent: "#7aa2f7",
})}\n`;
const JUNK_THEME_JSON = `${JSON.stringify({ name: "Junk" })}\n`;
/** First bytes of a WebM and an MP4 as ffmpeg writes them, padded with zeros. */
const media = (header: string, encoding: "hex" | "latin1") => {
  const bytes = Buffer.alloc(512);
  Buffer.from(header, encoding).copy(bytes);
  return bytes;
};
const WEBM = media(
  "1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810242858102",
  "hex",
);
const MP4 = media("\0\0\0\x20ftypisom\0\0\x02\0isomiso2avc1mp41", "latin1");

const readSettings = (baseDir: string): Record<string, unknown> => {
  const raw = NodeFS.readFileSync(settingsPathFor(baseDir), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
};

const writeSettings = (baseDir: string, settings: Record<string, unknown>) => {
  NodeFS.mkdirSync(NodePath.dirname(settingsPathFor(baseDir)), { recursive: true });
  NodeFS.writeFileSync(settingsPathFor(baseDir), `${JSON.stringify(settings, null, 2)}\n`);
};

describe("t3 theme", () => {
  it.effect("preserves settings it does not recognise", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      writeSettings(baseDir, {
        enableProviderUpdateChecks: false,
        somethingFromANewerBuild: { nested: true },
      });

      yield* runCli(["theme", "set", "ocean", "--base-dir", baseDir]);

      const settings = readSettings(baseDir);
      assert.equal(settings.defaultTheme, "ocean");
      assert.equal(settings.enableProviderUpdateChecks, false);
      assert.deepEqual(settings.somethingFromANewerBuild, { nested: true });
    }),
  );

  it.effect.each([{ extension: "json", relativePath: null }])(
    "publishes a .$extension theme file under its filename and sets it",
    ({ extension, relativePath }) =>
      Effect.gen(function* () {
        const baseDir = makeBaseDir();
        const themeFile = NodePath.join(baseDir, `nightfall.${extension}`);
        NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);

        yield* runCliIn(baseDir, [
          "theme",
          "set",
          relativePath ?? themeFile,
          "--base-dir",
          baseDir,
        ]);

        const published = NodePath.join(baseDir, "userdata", "themes", "nightfall.json");
        assert.equal(NodeFS.readFileSync(published, "utf8"), NIGHTFALL_THEME_JSON);
        assert.equal(readSettings(baseDir).defaultTheme, "nightfall");
        const residue = NodeFS.readdirSync(NodePath.dirname(published)).filter(
          (entry) => !entry.endsWith(".json"),
        );
        assert.deepEqual(residue, []);
      }),
  );

  it.effect("rejects a file that is not a theme and sets nothing", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "junk.json");
      NodeFS.writeFileSync(themeFile, JUNK_THEME_JSON);

      const failure = yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.include(String(failure), "not a valid theme file");
      assert.equal(NodeFS.existsSync(NodePath.join(baseDir, "userdata", "themes")), false);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect.skipIf(windowsHost)("restores the previous theme when a re-publish fails to set", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      writeSettings(baseDir, {});
      const userdataDir = NodePath.dirname(settingsPathFor(baseDir));
      const themesDir = NodePath.join(userdataDir, "themes");
      NodeFS.mkdirSync(themesDir, { recursive: true });
      const publishedPath = NodePath.join(themesDir, "nightfall.json");
      const previous =
        '{ "name": "Old Nightfall", "appearance": "dark", "canvas": "#000000", "accent": "#ffffff" }\n';
      NodeFS.writeFileSync(publishedPath, previous);
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);

      NodeFS.chmodSync(userdataDir, 0o555);
      try {
        yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(Effect.flip);
        assert.equal(NodeFS.readFileSync(publishedPath, "utf8"), previous);
      } finally {
        NodeFS.chmodSync(userdataDir, 0o755);
      }
    }),
  );

  it.effect("publishes a theme file with a background video and sets it", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      const clip = NodePath.join(baseDir, "clip.webm");
      NodeFS.writeFileSync(clip, WEBM);

      yield* runCli(["theme", "set", themeFile, "--background", clip, "--base-dir", baseDir]);

      const themesDir = NodePath.join(baseDir, "userdata", "themes");
      assert.deepEqual(NodeFS.readdirSync(themesDir).sort(), ["nightfall.json", "nightfall.webm"]);
      assert.deepEqual(NodeFS.readFileSync(NodePath.join(themesDir, "nightfall.webm")), WEBM);
      assert.equal(readSettings(baseDir).defaultTheme, "nightfall");
    }),
  );

  it.effect("gives a published theme a new background in place of its last one", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themesDir = NodePath.join(baseDir, "userdata", "themes");
      NodeFS.mkdirSync(themesDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.json"), NIGHTFALL_THEME_JSON);
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.webm"), WEBM);
      // Named for neither format: the copy is named for its bytes.
      const clip = NodePath.join(baseDir, "clip.video");
      NodeFS.writeFileSync(clip, MP4);

      yield* runCli(["theme", "set", "nightfall", "--background", clip, "--base-dir", baseDir]);

      assert.deepEqual(NodeFS.readdirSync(themesDir).sort(), ["nightfall.json", "nightfall.mp4"]);
      assert.equal(readSettings(baseDir).defaultTheme, "nightfall");
    }),
  );

  it.effect("keeps a theme's background and settings when another publisher holds the lock", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themesDir = NodePath.join(baseDir, "userdata", "themes");
      const previousSettings = { defaultTheme: "original" };
      writeSettings(baseDir, previousSettings);
      NodeFS.mkdirSync(themesDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.json"), NIGHTFALL_THEME_JSON);
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.webm"), WEBM);
      const clip = NodePath.join(baseDir, "clip.mp4");
      NodeFS.writeFileSync(clip, MP4);

      const outcome = yield* Effect.acquireUseRelease(
        Effect.promise(() =>
          lock(themesDir, { lockfilePath: NodePath.join(themesDir, ".t3-theme-publish.lock") }),
        ),
        () =>
          runCli(["theme", "set", "nightfall", "--background", clip, "--base-dir", baseDir]).pipe(
            Effect.match({ onFailure: String, onSuccess: () => "theme set succeeded" }),
          ),
        (release) => Effect.promise(() => release()),
      );

      assert.include(outcome, "is busy");
      assert.deepEqual(NodeFS.readdirSync(themesDir).sort(), ["nightfall.json", "nightfall.webm"]);
      assert.deepEqual(NodeFS.readFileSync(NodePath.join(themesDir, "nightfall.webm")), WEBM);
      assert.deepEqual(readSettings(baseDir), previousSettings);
    }),
  );

  it.effect("refuses a background that is not an image or video, and sets nothing", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      const notes = NodePath.join(baseDir, "notes.webm");
      NodeFS.writeFileSync(notes, "<svg onload=alert(1)>");

      const failure = yield* runCli([
        "theme",
        "set",
        themeFile,
        "--background",
        notes,
        "--base-dir",
        baseDir,
      ]).pipe(Effect.flip);

      assert.include(
        String(failure),
        `${notes} is not a JPEG, PNG, or WebP image, or a WebM or MP4 video.`,
      );
      assert.deepEqual(NodeFS.readdirSync(NodePath.join(baseDir, "userdata", "themes")), []);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect("refuses a background for a theme this machine does not publish", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const clip = NodePath.join(baseDir, "clip.webm");
      NodeFS.writeFileSync(clip, WEBM);

      const failure = yield* runCli([
        "theme",
        "set",
        "ocean",
        "--background",
        clip,
        "--base-dir",
        baseDir,
      ]).pipe(Effect.flip);

      assert.include(
        String(failure),
        'cannot go behind "ocean", which this machine does not publish',
      );
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect.skipIf(windowsHost)("puts the last background back when the theme fails to set", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      writeSettings(baseDir, {});
      const userdataDir = NodePath.dirname(settingsPathFor(baseDir));
      const themesDir = NodePath.join(userdataDir, "themes");
      NodeFS.mkdirSync(themesDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.json"), NIGHTFALL_THEME_JSON);
      NodeFS.writeFileSync(NodePath.join(themesDir, "nightfall.mp4"), MP4);
      const clip = NodePath.join(baseDir, "clip.webm");
      NodeFS.writeFileSync(clip, WEBM);

      NodeFS.chmodSync(userdataDir, 0o555);
      try {
        yield* runCli([
          "theme",
          "set",
          "nightfall",
          "--background",
          clip,
          "--base-dir",
          baseDir,
        ]).pipe(Effect.flip);
      } finally {
        NodeFS.chmodSync(userdataDir, 0o755);
      }
      assert.deepEqual(NodeFS.readdirSync(themesDir).sort(), ["nightfall.json", "nightfall.mp4"]);
      assert.deepEqual(NodeFS.readFileSync(NodePath.join(themesDir, "nightfall.mp4")), MP4);
    }),
  );
});
