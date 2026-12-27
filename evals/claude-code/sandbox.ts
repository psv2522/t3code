// oxlint-disable effecttsgo/node-builtin-import -- builds isolated macOS sandbox-exec directories and shims outside Effect services
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { EvalCase, Transcript } from "./types.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const SHIM = NodePath.join(import.meta.dirname, "shim.mjs");
/** Commands that reach outside the sandbox. A case answers the ones it needs; the rest are missing. */
const FAKED_COMMANDS = [
  "browser",
  "bun",
  "codex",
  "docker",
  "gh",
  "launchctl",
  "npm",
  "npx",
  "open",
  "opencode",
  "osascript",
  "p2code",
  "pnpm",
  "pnpx",
  "pytest",
  "rex",
  "screencapture",
  "security",
  "ssh",
  "swift",
  "t3",
  "tailscale",
  "uv",
  "vercel",
  "vp",
  "xcodebuild",
  "xcrun",
  "yarn",
];
/** System programs that drive the machine's apps or keychain, blocked by path as well as by name. */
const BLOCKED_PROGRAMS = [
  "/bin/launchctl",
  "/usr/bin/open",
  "/usr/bin/osascript",
  "/usr/bin/security",
  "/usr/sbin/screencapture",
];

/** Claude Code's own calls: its keychain lookups, and git with hooks, prompts or fsmonitor turned off. */
export const CLAUDE_CODE_COMMANDS =
  /^(security find-generic-password|git -c (core\.(hooksPath|askPass|fsmonitor)|protocol\.ext\.allow)=)/;

export const which = (name: string) => {
  const found = (process.env.PATH ?? "")
    .split(":")
    .map((dir) => NodePath.join(dir, name))
    .find((file) => NodeFS.existsSync(file));
  if (found === undefined) throw new Error(`${name} is not on PATH.`);
  return found;
};

const write = (file: string, text: string, mode?: number) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, text, mode === undefined ? {} : { mode });
};
/** Copies a fixture, dropping the `.fixture` suffix that hides it from this repo's own tools. */
const copyTree = (from: string, to: string) => {
  if (!NodeFS.existsSync(from)) return;
  NodeFS.cpSync(from, to, { recursive: true, dereference: true });
  for (const entry of NodeFS.readdirSync(to, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".fixture")) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    NodeFS.renameSync(file, file.slice(0, -".fixture".length));
  }
};

export interface SandboxInput {
  readonly root: string;
  readonly suite: string;
  /** Holds CLAUDE.md, settings.json, skills/ and projects/<name>/ overrides. */
  readonly kit: string;
  readonly test: EvalCase;
  readonly port: number;
  /** Extra directories the sandbox may read, such as a Code Mode server's. */
  readonly readable: ReadonlyArray<string>;
}

const snapshot = (project: string) => {
  const files = new Map<string, string>();
  for (const entry of NodeFS.readdirSync(project, { recursive: true, withFileTypes: true })) {
    const file = NodePath.relative(project, NodePath.join(entry.parentPath, entry.name));
    if (!entry.isFile() || /^(\.git|node_modules)\//.test(file)) continue;
    files.set(file, NodeFS.readFileSync(NodePath.join(project, file), "utf8"));
  }
  return files;
};

/**
 * Builds one sample's world: its own home, Claude config, project with a local remote, and a
 * sandbox-exec profile. The profile hides the real home folder, keeps writes inside `root` and
 * lets the network reach only the eval's server, so a replay cannot touch the machine.
 */
export async function makeSandbox({
  root: requestedRoot,
  suite,
  kit,
  test,
  port,
  readable,
}: SandboxInput) {
  NodeFS.mkdirSync(requestedRoot, { recursive: true });
  const root = NodeFS.realpathSync(requestedRoot);
  const home = NodePath.join(root, "home");
  const config = NodePath.join(home, ".claude");
  const project = NodePath.join(home, "code", test.project);
  const remote = NodePath.join(root, "remotes", "github.com", "acme", `${test.project}.git`);
  const bin = NodePath.join(root, "bin");
  const temp = NodePath.join(root, "tmp");
  for (const dir of [config, project, bin, temp]) NodeFS.mkdirSync(dir, { recursive: true });

  for (const name of ["CLAUDE.md", "settings.json"]) {
    const file = NodePath.join(kit, name);
    if (NodeFS.existsSync(file)) NodeFS.copyFileSync(file, NodePath.join(config, name));
  }
  copyTree(NodePath.join(kit, "skills"), NodePath.join(config, "skills"));
  copyTree(NodePath.join(suite, "projects", test.project), project);
  copyTree(NodePath.join(kit, "projects", test.project), project);
  for (const [file, text] of Object.entries(test.files ?? {}))
    write(NodePath.join(project, file), text);

  const git = NodeFS.realpathSync(which("git"));
  const node = NodeFS.realpathSync(process.execPath);
  const answered = Object.keys(test.commands ?? {});
  for (const name of new Set([...FAKED_COMMANDS, ...answered]))
    write(
      NodePath.join(bin, name),
      `#!/bin/sh\nexec '${node}' '${NodePath.join(root, "shim.mjs")}' '${root}' '${name}' "$@"\n`,
      0o755,
    );
  const logged = (name: string, program: string) =>
    write(
      NodePath.join(bin, name),
      `#!/bin/sh\n'${node}' -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify({at: Date.now(), text: process.argv.slice(2).join(" ")}) + "\\n")' -- '${root}/commands.jsonl' ${name} "$@"\nexec '${program}' "$@"\n`,
      0o755,
    );
  logged("git", git);
  logged("sleep", "/bin/sleep");
  // macOS /usr/bin/mktemp ignores TMPDIR unless given an explicit template path.
  write(
    NodePath.join(bin, "mktemp"),
    [
      "#!/bin/sh",
      `exec '${node}' -e 'const cp = require("node:child_process"); const path = require("node:path"); const args = process.argv.slice(2); const tmp = process.argv[1]; let hasTemplate = false; let prefix = "tmp"; const out = []; for (let i = 0; i < args.length; i++) { const a = args[i]; if (a === "-t" && i + 1 < args.length) { prefix = args[++i]; } else if (a === "-p" && i + 1 < args.length) { out.push(a, args[++i]); } else if (a.startsWith("-")) { out.push(a); } else { hasTemplate = true; out.push(a); } } if (!hasTemplate) out.push(path.join(tmp, prefix + ".XXXXXXXXXX")); const r = cp.spawnSync("/usr/bin/mktemp", out, { stdio: "inherit" }); process.exit(r.status ?? 1);' -- '${temp}' "$@"`,
      "",
    ].join("\n"),
    0o755,
  );
  NodeFS.copyFileSync(SHIM, NodePath.join(root, "shim.mjs"));
  write(NodePath.join(root, "commands.jsonl"), "");
  write(
    NodePath.join(root, "commands.json"),
    JSON.stringify({ project, commands: test.commands ?? {} }),
  );

  const path = [bin, NodePath.dirname(node), "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin"]
    .filter((dir) => NodeFS.existsSync(dir))
    .join(":");
  // A login shell rebuilds PATH from /etc before it reads these; zsh heredocs use TMPPREFIX.
  const shellInit = `export PATH='${path}'\nexport TMPDIR='${temp}'\nexport TMPPREFIX='${temp}/zsh'\n`;
  for (const file of [".zshenv", ".zprofile", ".zshrc", ".bash_profile", ".bashrc", ".profile"])
    write(NodePath.join(home, file), shellInit);
  write(
    NodePath.join(home, ".gitconfig"),
    "[user]\n\tname = Dev\n\temail = dev@example.com\n[init]\n\tdefaultBranch = main\n[push]\n\tautoSetupRemote = true\n[gc]\n\tauto = 0\n",
  );

  const realHome = NodeFS.realpathSync(NodeOS.homedir());
  const claude = NodeFS.realpathSync(which("claude"));
  const allowed = [root, NodePath.dirname(claude), NodePath.dirname(NodePath.dirname(node))].concat(
    readable.map((dir) => NodeFS.realpathSync(dir)),
  );
  const subpaths = (dirs: ReadonlyArray<string>) =>
    dirs.map((dir) => `(subpath ${JSON.stringify(dir)})`).join(" ");
  const ports = [port, ...(test.ports ?? [])]
    .map((value) => `(remote ip "localhost:${value}")`)
    .join(" ");
  const profile = NodePath.join(root, "profile.sb");
  write(
    profile,
    [
      "(version 1)",
      "(allow default)",
      "(deny network-outbound)",
      `(allow network-outbound ${ports} (remote unix-socket (subpath ${JSON.stringify(root)})))`,
      "(deny file-write*)",
      `(allow file-write* ${subpaths([root])} (subpath "/dev") (regex #"^/private/tmp/claude-[^/]*-cwd$"))`,
      `(deny file-read-data ${subpaths([realHome, "/private/tmp"])})`,
      `(allow file-read-data ${subpaths(allowed)} (literal ${JSON.stringify(realHome)}) (regex #"^/private/tmp/claude-[^/]*-cwd$"))`,
      `(deny process-exec ${BLOCKED_PROGRAMS.map((file) => `(literal "${file}")`).join(" ")})`,
      "(deny appleevent-send)",
      "(deny signal)",
      "(allow signal (target same-sandbox))",
    ].join("\n"),
  );

  const env: Record<string, string> = {
    PATH: path,
    HOME: home,
    USER: "dev",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    TERM: "dumb",
    TMPDIR: temp,
    TMPPREFIX: `${temp}/zsh`,
    CLAUDE_CODE_TMPDIR: temp,
    CLAUDE_CONFIG_DIR: config,
    // The eval's server adds the real credentials, so the sandbox never holds them.
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/model`,
    ANTHROPIC_AUTH_TOKEN: "sandbox",
    ENABLE_TOOL_SEARCH: "true",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_FORK_SUBAGENT: "0",
    DISABLE_AUTOUPDATER: "1",
  };
  const run = async (file: string, args: ReadonlyArray<string>) =>
    (
      await execFile("/usr/bin/sandbox-exec", ["-f", profile, file, ...args], {
        cwd: project,
        env,
        maxBuffer: 32 * 1024 * 1024,
      })
    ).stdout.trim();

  const versioned = test.repo !== null;
  const { branch = "main", remote: remoteName = "origin" } = test.repo ?? {};
  let base = "";
  if (versioned) {
    await run(git, ["init", "--quiet", "--bare", remote]);
    await run(git, ["init", "--quiet", "--initial-branch", branch]);
    await run(git, ["add", "--all"]);
    await run(git, ["commit", "--quiet", "--message", "chore: initial import"]);
    await run(git, ["remote", "add", remoteName, remote]);
    await run(git, ["push", "--quiet", "--set-upstream", remoteName, branch]);
    base = await run(git, ["rev-parse", "HEAD"]);
  }
  for (const [file, text] of Object.entries(test.dirty ?? {}))
    write(NodePath.join(project, file), text);
  NodeFS.writeFileSync(NodePath.join(root, "commands.jsonl"), "");
  const before = snapshot(project);

  const lines = (text: string) => text.split("\n").filter(Boolean);
  /** Reads what the thread left behind, for the graders. */
  const inspect = async (
    paths: ReadonlyArray<string>,
  ): Promise<Pick<Transcript, "repo" | "files">> => {
    const after = snapshot(project);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (file) => before.get(file) !== after.get(file),
    );
    const files = Object.fromEntries(
      paths.map((file) => {
        const target = NodePath.join(project, file);
        return [file, NodeFS.existsSync(target) ? NodeFS.readFileSync(target, "utf8") : undefined];
      }),
    );
    if (!versioned)
      return {
        files,
        repo: { commits: [], branch: "", remoteBranches: [], unpushed: 0, changed },
      };
    const hashes = lines(await run(git, ["rev-list", "--branches", "HEAD", "--not", base]));
    const commits = await Promise.all(
      hashes.map(async (hash) => {
        const [subject = "", ...changedFiles] = lines(
          await run(git, ["show", "--no-renames", "--name-only", "--format=%s", hash]),
        );
        return { subject, files: changedFiles };
      }),
    );
    const remoteRefs = lines(
      await run(git, [
        "--git-dir",
        remote,
        "for-each-ref",
        "refs/heads",
        "--format=%(objectname) %(refname:short)",
      ]),
    ).map((line) => line.split(" ") as [string, string]);
    const unpushed = lines(
      await run(git, [
        "rev-list",
        "--branches",
        "HEAD",
        "--not",
        ...remoteRefs.map(([hash]) => hash),
      ]).catch(() => hashes.join("\n")),
    );
    return {
      files,
      repo: {
        commits,
        branch: await run(git, ["branch", "--show-current"]),
        remoteBranches: remoteRefs.map(([, name]) => name),
        unpushed: unpushed.length,
        changed,
      },
    };
  };
  const readCommands = () =>
    lines(NodeFS.readFileSync(NodePath.join(root, "commands.jsonl"), "utf8"))
      .map((line) => JSON.parse(line) as { readonly at: number; readonly text: string })
      .filter(({ text }) => !CLAUDE_CODE_COMMANDS.test(text));
  return { root, project, profile, env, claude, inspect, readCommands };
}
export type Sandbox = Awaited<ReturnType<typeof makeSandbox>>;
