// @effect-diagnostics nodeBuiltinImport:off -- reads a plain folder of markdown files on this machine.
// @effect-diagnostics preferSchemaOverJson:off -- a two-field body from the composer's prompt bank.
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

/** SISO: the composer's prompt bank (apps/web/src/siso/PromptBank.tsx). The bank is the playbook's prompt folder, read
    on every GET so a new file shows without a release. GET answers `{ prompts: [{ file, title, text }] }`: the title is
    the first `# ` heading, the text the first fenced block, else the body. POST { title, text } saves a new file and
    never overwrites one. */
export const SISO_PROMPTS_PATH = "/api/siso/prompts";
const PROMPTS_DIR =
  process.env.SISO_PROMPTS_DIR ??
  NodePath.join(NodeOs.homedir(), "SISO_Workspace/SISO_Agents/siso-agent-playbook/prompts");

export interface SisoPrompt {
  file: string;
  title: string;
  text: string;
}

/** Title and pasteable text of one prompt file. */
export const parsePromptFile = (file: string, markdown: string): SisoPrompt => {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const headingAt = lines.findIndex((line) => /^#\s+\S/.test(line));
  const title =
    headingAt >= 0 ? lines[headingAt]!.replace(/^#\s+/, "").trim() : file.replace(/\.md$/i, "");
  const fence = /^([ \t]*)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\2[ \t]*$/m.exec(
    markdown.replace(/\r\n/g, "\n"),
  );
  const body = (headingAt >= 0 ? lines.slice(headingAt + 1) : lines).join("\n").trim();
  return { file, title, text: fence ? fence[3]!.trimEnd() : body };
};

/** A file name for a new prompt: lowercase words joined by dashes. */
export const promptFileName = (title: string) => {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug ? `${slug}.md` : null;
};

const reply = (status: number, body: unknown) =>
  HttpServerResponse.text(JSON.stringify(body), { status, contentType: "application/json" });

const signedIn = (scope: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    return (
      session._tag === "Some" && (session.value.scopes as ReadonlyArray<string>).includes(scope)
    );
  });

const readBank = Effect.promise(async () => {
  const names = await NodeFs.readdir(PROMPTS_DIR).catch(() => [] as string[]);
  const files = names.filter((name) => /\.md$/i.test(name) && name.toLowerCase() !== "readme.md");
  const prompts = await Promise.all(
    files.map(async (file) =>
      parsePromptFile(file, await NodeFs.readFile(NodePath.join(PROMPTS_DIR, file), "utf8")),
    ),
  );
  return prompts.toSorted((a, b) => a.title.localeCompare(b.title));
});

export const layerSisoPromptsRoute = HttpRouter.add(
  "GET",
  SISO_PROMPTS_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationReadScope)))
      return reply(401, { error: "Sign in first." });
    return reply(200, { prompts: yield* readBank });
  }),
);

export const layerSisoSavePromptRoute = HttpRouter.add(
  "POST",
  SISO_PROMPTS_PATH,
  Effect.gen(function* () {
    if (!(yield* signedIn(AuthOrchestrationOperateScope)))
      return reply(401, { error: "Sign in first." });
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = (yield* request.json.pipe(Effect.orElseSucceed(() => null))) as {
      title?: unknown;
      text?: unknown;
    } | null;
    const title = typeof body?.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    const file = promptFileName(title);
    if (!file || !text) return reply(400, { error: "A prompt needs a title and some text." });
    const longestFence = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longestFence + 1);
    const saved = yield* Effect.promise(() =>
      NodeFs.mkdir(PROMPTS_DIR, { recursive: true })
        .then(() =>
          NodeFs.writeFile(
            NodePath.join(PROMPTS_DIR, file),
            `# ${title}\n\nSaved from the SISO Code composer.\n\n${fence}\n${text}\n${fence}\n`,
            { flag: "wx" },
          ),
        )
        .then(
          () => "ok" as const,
          (error: NodeJS.ErrnoException) => (error.code === "EEXIST" ? "exists" : "failed"),
        ),
    );
    if (saved === "exists")
      return reply(409, { error: `${file} already exists; pick another title.` });
    if (saved === "failed") return reply(500, { error: "Could not write the prompt file." });
    return reply(200, { prompt: { file, title, text } });
  }),
);
