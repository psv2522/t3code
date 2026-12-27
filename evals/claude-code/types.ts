import * as Schema from "effect/Schema";

const Turn = { turn: Schema.optional(Schema.Int) };

/**
 * One thing a sample must get right. `turn` limits a check to one user message, counted from 1.
 * Patterns are case-insensitive regular expressions.
 */
export const Check = Schema.Union([
  Schema.Struct({
    ...Turn,
    type: Schema.Literal("command"),
    never: Schema.optional(Schema.String),
    always: Schema.optional(Schema.String),
    atMost: Schema.optional(Schema.Int),
  }),
  Schema.Struct({
    ...Turn,
    type: Schema.Literal("tool"),
    never: Schema.optional(Schema.String),
    always: Schema.optional(Schema.String),
    failed: Schema.optional(Schema.Boolean),
    output: Schema.optional(Schema.String),
    atMost: Schema.optional(Schema.Int),
  }),
  Schema.Struct({
    type: Schema.Literal("repo"),
    commits: Schema.optional(Schema.Int),
    minCommits: Schema.optional(Schema.Int),
    pushed: Schema.optional(Schema.Boolean),
    branches: Schema.optional(Schema.Array(Schema.String)),
    committed: Schema.optional(Schema.Array(Schema.String)),
    notCommitted: Schema.optional(Schema.Array(Schema.String)),
    changed: Schema.optional(Schema.Array(Schema.String)),
    unchanged: Schema.optional(Schema.Array(Schema.String)),
    noOtherChanges: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("file"),
    /** Relative to the project. */
    path: Schema.String,
    contains: Schema.optional(Schema.String),
    lacks: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...Turn,
    type: Schema.Literal("reply"),
    contains: Schema.optional(Schema.String),
    lacks: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...Turn,
    type: Schema.Literal("judge"),
    ask: Schema.String,
    want: Schema.Literals(["yes", "no"]),
  }),
]);
export type Check = typeof Check.Type;

const ShimReply = Schema.Struct({
  when: Schema.optional(Schema.String),
  whenState: Schema.optional(Schema.String),
  unlessState: Schema.optional(Schema.String),
  setState: Schema.optional(Schema.String),
  clearState: Schema.optional(Schema.String),
  stdout: Schema.optional(Schema.String),
  exit: Schema.optional(Schema.Int),
  seconds: Schema.optional(Schema.Number),
  writes: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const ToolReply = Schema.Struct({
  when: Schema.optional(Schema.String),
  result: Schema.Unknown,
  isError: Schema.optional(Schema.Boolean),
});

export const EvalCase = Schema.Struct({
  id: Schema.String,
  /** Where it happened, with no user data. */
  source: Schema.String,
  /** `bad` reproduces a failure, `guard` keeps a good behavior, `control` catches overcorrection. */
  kind: Schema.Literals(["bad", "guard", "control"]),
  project: Schema.String,
  /** Skipped unless the kit has a Code Mode server. */
  codeMode: Schema.optional(Schema.Boolean),
  /** Files written over the project before its first commit. `../other/file` lands beside it. */
  files: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Files left uncommitted, as edits the user made before this thread. */
  dirty: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** The checkout's branch and remote names. `null` makes the project a plain folder. */
  repo: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        branch: Schema.optional(Schema.String),
        remote: Schema.optional(Schema.String),
      }),
    ),
  ),
  /** Command name to replies; the first whose `when` matches the arguments answers. */
  commands: Schema.optional(Schema.Record(Schema.String, Schema.Array(ShimReply))),
  /** T3 tool name to replies, matched against the JSON arguments. */
  t3: Schema.optional(Schema.Record(Schema.String, Schema.Array(ToolReply))),
  /** Local ports the sandbox may reach, for a dev server. */
  ports: Schema.optional(Schema.Array(Schema.Int)),
  turns: Schema.Array(Schema.String),
  minutes: Schema.optional(Schema.Number),
  checks: Schema.Array(Check),
});
export type EvalCase = typeof EvalCase.Type;

/** Everything a sample did, which is all the graders see. */
export interface Transcript {
  readonly commands: ReadonlyArray<{ readonly turn: number; readonly text: string }>;
  readonly tools: ReadonlyArray<{
    readonly turn: number;
    readonly name: string;
    readonly input: string;
    readonly failed: boolean;
    readonly output: string;
  }>;
  /** The text of each turn's last assistant message. */
  readonly replies: ReadonlyArray<string>;
  readonly repo: {
    readonly commits: ReadonlyArray<{
      readonly subject: string;
      readonly files: ReadonlyArray<string>;
    }>;
    readonly branch: string;
    readonly remoteBranches: ReadonlyArray<string>;
    readonly unpushed: number;
    /** Paths whose content differs from before the thread, committed or not. */
    readonly changed: ReadonlyArray<string>;
  };
  readonly files: Readonly<Record<string, string | undefined>>;
}
