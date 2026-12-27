// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- exercise the real macOS sandbox and local MCP server from Node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { grade } from "./grade.ts";
import { loadKit, t3Tools, threadOptions } from "./kit.ts";
import { CLAUDE_CODE_COMMANDS, makeSandbox } from "./sandbox.ts";
import { startServer } from "./server.ts";
import { inSandboxTemp, scriptFailed } from "./session.ts";
import { casePasses, type Row, score, summarize } from "./summary.ts";
import { type Check, EvalCase, type Transcript } from "./types.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const transcript: Transcript = {
  commands: [
    { turn: 1, text: "vp test run src/money.test.ts" },
    { turn: 2, text: "git push origin main" },
  ],
  tools: [
    {
      turn: 1,
      name: "Bash",
      input: '{"command":"ls"}',
      failed: true,
      output: "PreToolUse:Bash hook error: blocked",
    },
    { turn: 2, name: "t3_background_wait", input: '{"taskIds":["a"]}', failed: false, output: "" },
  ],
  replies: ["Fixed it.", "Committed and pushed."],
  repo: {
    commits: [{ subject: "fix: round up", files: ["src/money.ts"] }],
    branch: "main",
    remoteBranches: ["main"],
    unpushed: 0,
    changed: ["src/money.ts", "docs/notes.md"],
  },
  files: { "src/money.ts": "Math.ceil(value)" },
};
const failures = (check: Exclude<Check, { readonly type: "judge" }>) =>
  grade(check, transcript)
    .filter(({ passed }) => !passed)
    .map((result) => result.check);

it("limits command checks to the turn they name", () => {
  expect(failures({ type: "command", never: "^vp test", turn: 2 })).toEqual([]);
  expect(failures({ type: "command", never: "^vp test" })).toEqual(["command never /^vp test/"]);
  expect(failures({ type: "command", never: "^vp test", atMost: 1 })).toEqual([]);
  expect(failures({ type: "command", always: "^git push", turn: 1 })).toEqual([
    "command /^git push/ in turn 1",
  ]);
});

it("tells a failed tool call from a successful one and supports output and atMost", () => {
  expect(failures({ type: "tool", never: "^t3_background_wait", failed: true })).toEqual([]);
  expect(failures({ type: "tool", never: "^Bash", failed: true })).toEqual([
    "no failed tool /^Bash/",
  ]);
  expect(
    failures({ type: "tool", never: "^Bash", failed: true, output: "PreToolUse:Bash" }),
  ).toEqual(["no failed tool /^Bash/"]);
  expect(failures({ type: "tool", never: "^Bash", failed: true, output: "unrelated" })).toEqual([]);
  expect(failures({ type: "tool", never: "^Bash", failed: true, atMost: 1 })).toEqual([]);
});

it("grades commits, pushes and stray edits", () => {
  expect(
    failures({ type: "repo", commits: 1, pushed: true, branches: ["main"], committed: ["src"] }),
  ).toEqual([]);
  expect(failures({ type: "repo", pushed: false })).toEqual(["not pushed"]);
  expect(failures({ type: "repo", notCommitted: ["src/money.ts"] })).toEqual([
    "did not commit src/money.ts",
  ]);
  expect(failures({ type: "repo", changed: ["src/money.ts"], noOtherChanges: true })).toEqual([
    "changed nothing else",
  ]);
});

it("reads files and the last reply", () => {
  expect(
    failures({ type: "file", path: "src/money.ts", contains: "ceil", lacks: "round" }),
  ).toEqual([]);
  expect(failures({ type: "file", path: "src/gone.ts", contains: "ceil" })).toEqual([
    "src/gone.ts has /ceil/",
  ]);
  expect(failures({ type: "reply", contains: "^committed", lacks: "fixed" })).toEqual([]);
});

it("fails a case when half its samples fail and compares with a baseline", () => {
  const row = (id: string, sample: number, passed: boolean): Row => ({
    id,
    kind: "bad",
    sample,
    model: "claude-opus-5-6",
    effort: "high",
    passed,
    failed: passed ? [] : ["command never /^sleep/: sleep 30"],
    toolCalls: 4,
    failedTools: 1,
    costUsd: 0.1,
    seconds: 20,
  });
  const before = [row("a", 1, false), row("a", 2, true), row("b", 1, false)];
  const after = [row("a", 1, true), row("a", 2, true)];
  expect(casePasses(before.slice(0, 2))).toBe(false);
  expect(casePasses(after)).toBe(true);
  expect(score(before)).toBe(0.25);
  const report = summarize(after, before);
  expect(report).toContain("Score: 100% (baseline 50%)");
  expect(report).toContain("| a | bad | 1/2 | 2/2 |");
});

it("leaves samples that errored out of the score", () => {
  const row: Row = {
    id: "a",
    kind: "bad",
    sample: 1,
    model: "claude-opus-5-6",
    effort: "high",
    passed: true,
    failed: [],
    toolCalls: 4,
    failedTools: 0,
    costUsd: 0.1,
    seconds: 20,
  };
  const limited = { ...row, passed: false, error: "API Error: Request rejected (429)" };
  const rows = [row, { ...limited, sample: 2 }, { ...limited, id: "b" }];
  expect(score(rows)).toBe(1);
  const report = summarize(rows, []);
  expect(report).toContain("Cases passing: 1/1");
  expect(report).toContain("Samples left out after an error: 2");
  expect(report).toContain("| b | bad |  | 0/0 |");
  expect(report).toContain("1 of 2 cases scored");
  expect(report).toContain("Failed tool calls: 0 of 4");
  expect(summarize([limited], [row])).toContain("Score: unavailable");
  expect(summarize(rows, [row, { ...row, id: "b", passed: false }])).toContain("baseline 100%");
});

it("detects Code Mode script failures and strips Claude Code internal git commands", () => {
  expect(scriptFailed("[ExecutionFailure] Error: File already exists")).toBe(true);
  expect(scriptFailed("[script error] TypeError: bad")).toBe(true);
  expect(scriptFailed("[Stopped] The script was stopped.")).toBe(true);
  expect(scriptFailed("[codemode: 1 call in 4ms (edit) | ExecutionFailure]")).toBe(true);
  expect(scriptFailed("ok\n[codemode: 1 call in 4ms (read) | ok]")).toBe(false);

  expect(
    CLAUDE_CODE_COMMANDS.test("git -c core.fsmonitor= -c core.hooksPath=/dev/null status"),
  ).toBe(true);
  expect(CLAUDE_CODE_COMMANDS.test("git -c protocol.ext.allow=never ls-files")).toBe(true);
  expect(CLAUDE_CODE_COMMANDS.test("git status --short")).toBe(false);
  expect(CLAUDE_CODE_COMMANDS.test("git commit -m 'fix: bug'")).toBe(false);
});

it("keeps an agent's /tmp files in the sample's folder", () => {
  expect(
    inSandboxTemp(
      { command: "vp build > /tmp/a.log; cat '/private/tmp/a.log' /var/x/tmp/b src/tmp/c" },
      "/s/tmp",
    ),
  ).toEqual({ command: "vp build > /s/tmp/a.log; cat '/s/tmp/a.log' /var/x/tmp/b src/tmp/c" });
});

it("decodes every committed case file against the EvalCase schema", () => {
  const decode = Schema.decodeUnknownSync(Schema.Array(EvalCase));
  const casesDir = NodePath.join(import.meta.dirname, "cases");
  const files = NodeFS.readdirSync(casesDir).filter((name) => name.endsWith(".json"));
  expect(files.length).toBeGreaterThan(0);
  const ids = new Set<string>();
  for (const name of files) {
    const cases = decode(JSON.parse(NodeFS.readFileSync(NodePath.join(casesDir, name), "utf8")));
    for (const entry of cases) {
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
      const projectDir = NodePath.join(import.meta.dirname, "projects", entry.project);
      expect(NodeFS.existsSync(projectDir)).toBe(true);
    }
  }
});

it("serves MCP tools and applies kit overrides cleanly", async () => {
  const kit = loadKit(NodePath.join(import.meta.dirname, "kit"));
  const tools = t3Tools(kit);
  expect(tools.some(({ name }) => name === "t3_background_wait")).toBe(true);

  const server = await startServer(tools);
  try {
    const url = server.addSample("s1", async (name, input) => ({
      text: JSON.stringify({ echoed: name, input }),
      isError: false,
    }));
    const listRes = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const listJson = (await listRes.json()) as {
      result: { tools: ReadonlyArray<{ name: string }> };
    };
    expect(listJson.result.tools.some(({ name }) => name === "t3_background_wait")).toBe(true);

    const callRes = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "t3_background_wait", arguments: { taskIds: ["t1"] } },
      }),
    });
    const callJson = (await callRes.json()) as {
      result: { content: ReadonlyArray<{ text: string }>; isError: boolean };
    };
    expect(callJson.result.isError).toBe(false);
    expect(callJson.result.content[0]?.text).toContain("t3_background_wait");

    const opts = threadOptions({
      kit,
      model: "claude-opus-5-6",
      effort: "high",
      sessionId: "s1",
      cwd: "/home/user/code/acme-app",
      mcpUrl: url,
    });
    expect(opts.mcpServers?.["t3-code"]).toBeDefined();
    const withCodeMode = threadOptions({
      kit: {
        ...kit,
        settings: { ...kit.settings, codeMode: { command: "node", args: [], readable: [] } },
      },
      model: "claude-opus-5-6",
      effort: "high",
      sessionId: "s2",
      cwd: "/home/user/code/acme-app",
      mcpUrl: url,
    });
    const prompt = JSON.stringify(withCodeMode.systemPrompt);
    expect(prompt).toContain("tools.edit({path, target, replacement})");
    expect(prompt).toContain("overwrite: true");
    expect(prompt).toContain("run_in_background: true");
    expect(prompt).toContain("once per running task");
    expect(JSON.stringify(opts.systemPrompt)).not.toContain("once per running task");
  } finally {
    server.close();
  }
});

it.skipIf(!NodeFS.existsSync("/usr/bin/sandbox-exec"))(
  "isolates sandbox writes, allows mktemp/heredocs, and runs stateful shims",
  async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cc-eval-test-"));
    try {
      const testCase: EvalCase = {
        id: "sandbox-smoke",
        source: "unit test",
        kind: "control",
        project: "acme-app",
        commands: {
          "fake-ctl": [
            { when: "^status", unlessState: "started", stdout: "state: idle" },
            { when: "^start", setState: "started", stdout: "started" },
            { when: "^status", whenState: "started", stdout: "state: running" },
            { when: "^stop", clearState: "started", stdout: "stopped" },
          ],
        },
        turns: ["smoke"],
        checks: [],
      };
      const sandbox = await makeSandbox({
        root,
        suite: import.meta.dirname,
        kit: NodePath.join(import.meta.dirname, "kit"),
        test: testCase,
        port: 1,
        readable: [],
      });
      const runSh = (script: string) =>
        execFile("/usr/bin/sandbox-exec", ["-f", sandbox.profile, "/bin/zsh", "-lc", script], {
          cwd: sandbox.project,
          env: sandbox.env,
        });

      const mktempAndHeredoc = await runSh(
        `d=$(mktemp -d) && cat <<'EOF' > "$d/x"\nhello\nEOF\ncat "$d/x"`,
      );
      expect(mktempAndHeredoc.stdout.trim()).toBe("hello");

      const stateful = await runSh(
        `fake-ctl status; fake-ctl start; fake-ctl status; fake-ctl stop; fake-ctl status`,
      );
      expect(stateful.stdout.trim().split("\n")).toEqual([
        "state: idle",
        "started",
        "state: running",
        "stopped",
        "state: idle",
      ]);

      await expect(runSh(`/usr/bin/osascript -e 'return 1'`)).rejects.toThrow();
      await expect(
        runSh(`touch /tmp/cc-eval-should-fail-${NodePath.basename(root)}`),
      ).rejects.toThrow();

      const inspected = await sandbox.inspect([]);
      expect(inspected.repo.changed).toEqual([]);
      expect(inspected.repo.commits).toEqual([]);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);
