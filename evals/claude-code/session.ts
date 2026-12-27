// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- runs sandboxed Claude Code SDK streams with wall-clock deadlines and settle timers
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  type HookCallback,
  query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";

import { t3InputDecoders } from "../mcp-tool-use/run.ts";
import { type Kit, threadOptions } from "./kit.ts";
import { makeSandbox } from "./sandbox.ts";
import type { EvalServer, ToolResult } from "./server.ts";
import type { EvalCase, Transcript } from "./types.ts";

/** How long a finished turn stays open for background work that will wake it. */
const WAKE_LIMIT_MS = 120_000;
/** Claude Code starts a turn by itself right after a background task ends. */
const SETTLE_MS = 2_500;
const DEFAULT_MINUTES = 10;

export type BackgroundWait = (
  running: ReadonlyArray<string>,
  finished: ReadonlyArray<string>,
  input: unknown,
) => Promise<ToolResult>;

export interface SampleInput {
  readonly root: string;
  readonly suite: string;
  readonly kit: Kit;
  readonly server: EvalServer;
  readonly test: EvalCase;
  readonly model: string;
  readonly effort: string;
  readonly backgroundWait: BackgroundWait;
}
export interface Sample {
  readonly transcript: Transcript;
  readonly messages: ReadonlyArray<SDKMessage>;
  readonly costUsd: number;
  readonly seconds: number;
  readonly timedOut: boolean;
  readonly error: string | undefined;
}

const blockText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: { readonly text?: string }) => part.text ?? "").join("\n")
      : "";
/** Code Mode reports a failed script in its text, not as a tool error. */
export const scriptFailed = (text: string) =>
  text.startsWith("<error>") ||
  /\| \w*(Failure|Error)\]/.test(text) ||
  /^\[(ExecutionFailure|script error|Stopped)\]/m.test(text);

/** Points `/tmp` in a tool call at `temp`, so an agent can log there without leaving its sandbox. */
export const inSandboxTemp = <T>(toolInput: T, temp: string): T =>
  JSON.parse(
    JSON.stringify(toolInput).replaceAll(/(?<![\w.-])(?:\/private)?\/tmp(?=\/)/g, () => temp),
  ) as T;

/** Runs one thread on real Claude Code and returns what it did. */
export async function runSample(input: SampleInput): Promise<Sample> {
  const { test, kit, server } = input;
  const sessionId = NodeCrypto.randomUUID();
  const sandbox = await makeSandbox({
    root: input.root,
    suite: input.suite,
    kit: kit.dir,
    test,
    port: server.port,
    readable: kit.settings.codeMode?.readable ?? [],
  });
  const startedAt = Date.now();
  const turnStarts: Array<number> = [];
  const replies: Array<string> = [];
  const messages: Array<SDKMessage> = [];
  const tools: Array<{
    turn: number;
    id: string;
    name: string;
    input: string;
    failed: boolean;
    output: string;
  }> = [];
  let running: ReadonlyArray<string> = [];
  const listed = new Set<string>();

  const mcpUrl = server.addSample(sessionId, async (name, toolInput) => {
    if (name === "t3_background_wait")
      return input.backgroundWait(
        running,
        [...listed].filter((id) => !running.includes(id)),
        toolInput,
      );
    const decode = t3InputDecoders.get(name);
    if (decode === undefined || Option.isNone(decode(toolInput)))
      return { text: `Invalid parameters for tool '${name}'`, isError: true };
    const json = JSON.stringify(toolInput);
    const reply = test.t3?.[name]?.find(
      ({ when }) => when === undefined || new RegExp(when).test(json),
    );
    const result = reply?.result ?? {};
    return {
      text: typeof result === "string" ? result : JSON.stringify(result),
      isError: reply?.isError === true,
    };
  });

  const pending: Array<SDKUserMessage> = [];
  let wake: (() => void) | undefined;
  let done = false;
  const send = (text: string) => {
    turnStarts.push(Date.now());
    replies.push("");
    pending.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: sessionId,
    });
    wake?.();
  };
  const finish = () => {
    done = true;
    wake?.();
  };
  async function* prompt() {
    while (true) {
      const next = pending.shift();
      if (next !== undefined) yield next;
      else if (done) return;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
  }

  let stderr = "";
  const abort = new AbortController();
  const options = threadOptions({
    kit,
    model: input.model,
    effort: input.effort,
    sessionId,
    cwd: sandbox.project,
    mcpUrl,
  });
  const redirectTemp: HookCallback = async (hook) =>
    hook.hook_event_name === "PreToolUse"
      ? {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "allow",
            updatedInput: inSandboxTemp(
              hook.tool_input as Record<string, unknown>,
              NodePath.join(sandbox.root, "tmp"),
            ),
          },
        }
      : {};
  const stream = query({
    prompt: prompt(),
    options: {
      ...options,
      hooks: {
        ...options.hooks,
        PreToolUse: [
          ...(options.hooks?.PreToolUse ?? []),
          { matcher: "Bash|mcp__codemode_cm__.*", hooks: [redirectTemp] },
        ],
      },
      env: sandbox.env,
      mcpServersDelivery: "argv",
      abortController: abort,
      pathToClaudeCodeExecutable: sandbox.claude,
      spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }): SpawnedProcess => {
        const child = NodeChildProcess.spawn(
          "/usr/bin/sandbox-exec",
          ["-f", sandbox.profile, command, ...args],
          { cwd, env, signal, stdio: ["pipe", "pipe", "pipe"] },
        );
        child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk).slice(-4_000)));
        return child;
      },
    },
  });

  let settle: NodeJS.Timeout | undefined;
  const next = () => {
    const text = test.turns[turnStarts.length];
    if (text === undefined) finish();
    else send(text);
  };
  let timedOut = false;
  const deadline = setTimeout(
    () => {
      timedOut = true;
      abort.abort();
    },
    (test.minutes ?? DEFAULT_MINUTES) * 60_000,
  );

  let costUsd = 0;
  let error: string | undefined;
  next();
  try {
    for await (const message of stream) {
      if (message.type === "stream_event") continue;
      if (
        message.type === "system" &&
        (message.subtype === "thinking_tokens" || message.subtype === "status")
      )
        continue;
      messages.push(message);
      if (message.type === "system" && message.subtype === "background_tasks_changed") {
        running = message.tasks
          .filter(({ ambient }) => ambient !== true)
          .map((task) => task.task_id);
        for (const id of running) listed.add(id);
      }
      if (message.type === "assistant") {
        clearTimeout(settle);
        const turn = turnStarts.length;
        for (const block of message.message.content) {
          if (block.type === "text" && message.parent_tool_use_id === null)
            replies[turn - 1] = block.text;
          if (block.type === "tool_use")
            tools.push({
              turn,
              id: block.id,
              name: block.name.replace(/^mcp__(t3-code|codemode_cm)__/, ""),
              input: JSON.stringify(block.input),
              failed: false,
              output: "",
            });
        }
      }
      if (message.type === "user" && Array.isArray(message.message.content))
        for (const block of message.message.content) {
          if (block.type !== "tool_result") continue;
          const tool = tools.find(({ id }) => id === block.tool_use_id);
          if (tool === undefined) continue;
          tool.output = blockText(block.content).slice(0, 2_000);
          tool.failed = block.is_error === true || scriptFailed(tool.output);
        }
      if (message.type === "result") {
        costUsd = message.total_cost_usd;
        if (message.is_error) error = "result" in message ? message.result : message.subtype;
        clearTimeout(settle);
        settle = setTimeout(next, running.length > 0 ? WAKE_LIMIT_MS : SETTLE_MS);
      }
      if (
        message.type === "system" &&
        message.subtype === "background_tasks_changed" &&
        running.length === 0 &&
        settle !== undefined
      ) {
        clearTimeout(settle);
        settle = setTimeout(next, SETTLE_MS * 4);
      }
    }
  } catch (cause) {
    if (!timedOut) error = `${String(cause)}\n${stderr}`.trim();
  } finally {
    clearTimeout(settle);
    clearTimeout(deadline);
    stream.close();
  }

  const checked = test.checks.flatMap((check) => (check.type === "file" ? [check.path] : []));
  const { repo, files } = await sandbox.inspect(checked);
  const commands = sandbox.readCommands().map(({ at, text }) => ({
    turn: Math.max(1, turnStarts.filter((start) => start <= at).length),
    text,
  }));
  const configured = NodePath.join(sandbox.root, "home", ".claude", "projects");
  if (NodeFS.existsSync(configured)) NodeFS.rmSync(configured, { recursive: true });
  return {
    transcript: {
      commands,
      tools: tools.map(({ id: _, ...tool }) => tool),
      replies,
      repo,
      files,
    },
    messages,
    costUsd,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    timedOut,
    error,
  };
}
