import * as Schema from "effect/Schema";

export const SisoTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.String,
  priority: Schema.String,
  stage: Schema.String,
  owner: Schema.NullOr(Schema.String),
  updated: Schema.String,
  next: Schema.optionalKey(Schema.NullOr(Schema.String)),
  short: Schema.optionalKey(Schema.String),
  stage_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  shots: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ before: Schema.String, after: Schema.String })),
  ),
});
export type SisoTask = typeof SisoTask.Type;
export const SisoTaskIndex = Schema.Struct({
  updated: Schema.String,
  tasks: Schema.Array(SisoTask),
});
export type SisoTaskIndex = typeof SisoTaskIndex.Type;
export const SisoConsolePost = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.String,
  body: Schema.String,
  agent: Schema.NullOr(Schema.String),
  ts: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  resolved: Schema.Boolean,
  answered: Schema.Boolean,
});
export type SisoConsolePost = typeof SisoConsolePost.Type;
export const SisoConsoleFeed = Schema.Struct({
  posts: Schema.Array(SisoConsolePost),
  availability: Schema.Literals(["available", "unavailable", "disabled"]),
  truncated: Schema.Boolean,
  error: Schema.optionalKey(Schema.String),
});
export type SisoConsoleFeed = typeof SisoConsoleFeed.Type;
