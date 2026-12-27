#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import
/**
 * Replays short threads on real Claude Code with T3 Code's system prompt, MCP tools and hooks, in
 * a sandbox that cannot reach the machine. See README.md for how to run it and add cases.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { makeBackgroundWait } from "../mcp-tool-use/backgroundWait.ts";
import { type CheckResult, grade } from "./grade.ts";
import { loadKit, snapshotKit, t3Tools } from "./kit.ts";
import { runSample, type BackgroundWait } from "./session.ts";
import { callModel, startServer } from "./server.ts";
import { type Row, summarize } from "./summary.ts";
import { EvalCase, type Check, type Transcript } from "./types.ts";

const JUDGE_MODEL = "claude-haiku-5-5";
const json = Schema.fromJsonString(Schema.Unknown, { space: 1 });
const encodeJson = Schema.encodeSync(json);
const decodeJson = Schema.decodeSync(json);
const decodeCases = Schema.decodeUnknownSync(Schema.Array(EvalCase));

const loadCases = (suite: string) => {
  const dir = NodePath.join(suite, "cases");
  return NodeFS.readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .toSorted()
    .flatMap((name) =>
      decodeCases(JSON.parse(NodeFS.readFileSync(NodePath.join(dir, name), "utf8"))),
    );
};

/** Asks a small model one yes-or-no question about a turn, for what a pattern cannot decide. */
async function judge(
  check: Extract<Check, { readonly type: "judge" }>,
  turns: ReadonlyArray<string>,
  transcript: Transcript,
): Promise<CheckResult> {
  const turn = check.turn ?? transcript.replies.length;
  const name = `judge: ${check.ask} (${check.want})`;
  const response = await callModel("/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      max_tokens: 2_000,
      messages: [
        {
          role: "user",
          content: `A user is working with a coding agent. Judge only the agent's final reply.\n\n<user_message>\n${turns[turn - 1]}\n</user_message>\n\n<agent_reply>\n${transcript.replies[turn - 1]}\n</agent_reply>\n\nQuestion: ${check.ask}\n\nGive one sentence of reasoning, then end with a line that is only YES or NO.`,
        },
      ],
    }),
  });
  if (!response.ok) throw new Error(`The judge failed with HTTP ${response.status}.`);
  const reply = (await response.json()) as {
    readonly content: ReadonlyArray<{ readonly text?: string }>;
  };
  const text = reply.content
    .map((block) => block.text ?? "")
    .join("")
    .trim();
  const answer = /\b(YES|NO)\W*$/.exec(text)?.[1]?.toLowerCase();
  if (answer === undefined) throw new Error("The judge gave no answer.");
  return { check: name, passed: answer === check.want, detail: text.slice(0, 300) };
}

const command = Command.make(
  "claude-code",
  {
    out: Flag.String("out"),
    suite: Flag.String("suite").pipe(Flag.withDefault(import.meta.dirname)),
    kit: Flag.String("kit").pipe(Flag.withDefault(NodePath.join(import.meta.dirname, "kit"))),
    snapshot: Flag.Boolean("snapshot").pipe(Flag.withDefault(false)),
    model: Flag.String("model").pipe(Flag.withDefault("claude-opus-5-6")),
    effort: Flag.String("effort").pipe(Flag.withDefault("high")),
    cases: Flag.String("case").pipe(Flag.withDefault("")),
    samples: Flag.Int("samples").pipe(Flag.withDefault(3)),
    concurrency: Flag.Int("concurrency").pipe(Flag.withDefault(4)),
    baseline: Flag.String("baseline").pipe(Flag.withDefault("")),
    keep: Flag.Boolean("keep").pipe(Flag.withDefault(false)),
  },
  Effect.fn("claudeCodeEval.run")(function* (flags) {
    const kit = loadKit(NodePath.resolve(flags.kit));
    if (flags.snapshot) {
      snapshotKit(NodePath.resolve(flags.out), kit);
      return yield* Effect.log(`Wrote the live text to ${flags.out}`);
    }
    if ((yield* HostProcess.Platform) !== "darwin")
      return yield* Effect.die(new Error("This eval needs sandbox-exec, which only macOS has."));
    const suite = NodePath.resolve(flags.suite);
    const wanted = flags.cases.split(",").filter(Boolean);
    const all = loadCases(suite);
    const unknown = wanted.filter((id) => !all.some((test) => test.id === id));
    if (unknown.length > 0)
      return yield* Effect.die(new Error(`No case named ${unknown.join(", ")}.`));
    const chosen = all.filter(({ id }) => wanted.length === 0 || wanted.includes(id));
    const tests = chosen.filter(
      ({ codeMode }) => codeMode !== true || kit.settings.codeMode !== undefined,
    );
    if (tests.length < chosen.length)
      yield* Effect.log(
        `Skipped ${chosen.length - tests.length} cases that need a kit with a Code Mode server.`,
      );

    const context = yield* Effect.context<Effect.Services<ReturnType<typeof makeBackgroundWait>>>();
    const backgroundWait: BackgroundWait = (running, finished, input) =>
      Effect.runPromiseWith(context)(
        makeBackgroundWait(running, 0, finished).pipe(
          Effect.flatMap((call) => call(input)),
          Effect.scoped,
        ),
      );
    const server = yield* Effect.acquireRelease(
      Effect.promise(() => startServer(t3Tools(kit))),
      ({ close }) => Effect.sync(close),
    );
    const out = NodePath.resolve(flags.out);
    NodeFS.mkdirSync(NodePath.join(out, "samples"), { recursive: true });
    const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cc-eval-"));

    const jobs = tests.flatMap((test) =>
      Array.from({ length: flags.samples }, (_, index) => ({ test, sample: index + 1 })),
    );
    const rows = yield* Effect.forEach(
      jobs,
      ({ test, sample }) =>
        Effect.promise(async (): Promise<Row> => {
          const name = `${test.id}-${sample}`;
          const root = NodePath.join(work, name);
          const result = await runSample({
            root,
            suite,
            kit,
            server,
            test,
            model: flags.model,
            effort: flags.effort,
            backgroundWait,
          });
          const checks: Array<CheckResult> = [];
          let runError = result.error;
          for (const check of test.checks) {
            if (check.type === "judge") {
              if (runError !== undefined || result.timedOut) continue;
              try {
                checks.push(await judge(check, test.turns, result.transcript));
              } catch (cause) {
                runError = String(cause);
              }
            } else {
              checks.push(...grade(check, result.transcript));
            }
          }
          const { messages, ...summary } = result;
          NodeFS.writeFileSync(
            NodePath.join(out, "samples", `${name}.json`),
            `${encodeJson({ case: test.id, sample, checks, ...summary, error: runError, messages })}\n`,
          );
          if (!flags.keep) NodeFS.rmSync(root, { recursive: true, force: true });
          const failed = checks
            .filter(({ passed }) => !passed)
            .map(({ check, detail }) => (detail === "" ? check : `${check}: ${detail}`));
          if (result.timedOut) failed.push("timed out");
          return {
            id: test.id,
            kind: test.kind,
            sample,
            model: flags.model,
            effort: flags.effort,
            passed:
              runError === undefined && !result.timedOut && checks.every(({ passed }) => passed),
            failed,
            toolCalls: result.transcript.tools.length,
            failedTools: result.transcript.tools.filter(({ failed }) => failed).length,
            costUsd: result.costUsd,
            seconds: result.seconds,
            ...(result.timedOut ? { timedOut: true } : {}),
            ...(runError === undefined ? {} : { error: runError }),
          };
        }).pipe(
          Effect.tap((row) =>
            Effect.log(
              `${row.id} #${row.sample} ${row.passed ? "passed" : "FAILED"} (${row.seconds}s)`,
            ),
          ),
        ),
      { concurrency: flags.concurrency },
    );
    if (!flags.keep) NodeFS.rmSync(work, { recursive: true, force: true });
    NodeFS.writeFileSync(NodePath.join(out, "results.json"), `${encodeJson(rows)}\n`);
    const baseline = (
      flags.baseline === "" ? [] : decodeJson(NodeFS.readFileSync(flags.baseline, "utf8"))
    ) as ReadonlyArray<Row>;
    const report = summarize(rows, baseline);
    NodeFS.writeFileSync(NodePath.join(out, "summary.md"), report);
    yield* Effect.log(`\n${report}`);
  }, Effect.scoped),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer)),
    NodeRuntime.runMain,
  );
