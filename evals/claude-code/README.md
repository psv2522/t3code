# Claude Code

Replays short threads on the real Claude Code binary, with T3 Code's system prompt, MCP tools and hooks, and checks what the agent did. Each case reproduces a mistake agents keep making: a call the tools refuse, a job waited on the wrong way, a commit that takes too much.

[mcp-tool-use](../mcp-tool-use/) replays one model turn at a time against a made-up shell and is cheaper. Use this eval when the mistake depends on Claude Code itself: its own tools, skills, `CLAUDE.md`, hooks or background tasks.

## Run

```sh
cd evals
pnpm claude-code --case wait-job-elsewhere --samples 1 --out runs/check
pnpm claude-code --kit runs/my-kit --out runs/after --baseline runs/before/results.json
```

- Needs macOS, and `claude` signed in or `ANTHROPIC_*` variables set as you would for Claude Code. Runs count against that login.
- Flags: `--case <ids>`, `--samples <n>` (default 3), `--concurrency <n>` (default 4), `--model <id>`, `--effort <level>`, `--kit <dir>`, `--suite <dir>`, `--baseline <results.json>`, and `--keep` to leave the sandboxes on disk.
- `summary.md` in `--out` has the score, `samples/` every message. A sample that ended in an error, such as a rate limit, is left out of the score.
- Cost: a sample costs about $0.15 on Opus 5.6 at high effort, at API prices.

## Kits

A kit is a folder with everything the agent reads, as ordinary files:

| File                   | What it is                                                               |
| ---------------------- | ------------------------------------------------------------------------ |
| `CLAUDE.md`, `skills/` | The user's global instructions and skills.                               |
| `settings.json`        | Claude Code settings.                                                    |
| `projects/<project>/`  | Files laid over a case's project, such as its `AGENTS.md`.               |
| `system-append.md`     | The text T3 adds to the system prompt. Without it, this checkout's text. |
| `t3-tools.json`        | T3's tool descriptions and schemas. Without it, this checkout's tools.   |
| `kit.json`             | `browser`, `device` and `codeMode`: which tools the thread has.          |

`kit/` is the default. To try changes on your own setup, copy it into a new folder, edit it and run it with `--kit`:

```sh
mkdir -p runs/my-kit && cp claude-code/kit/kit.json runs/my-kit/
pnpm claude-code --snapshot --kit runs/my-kit --out runs/my-kit
```

Set `kit.json` before the snapshot, because T3's text depends on it. A snapshot holds your own instructions and skills, so keep it in `runs/`, which is gitignored. Delete `system-append.md` and `t3-tools.json` from it to test a change made in source instead.

Cases with `codeMode` need a Code Mode server and are skipped without one:

```json
{
  "codeMode": {
    "command": "node",
    "args": ["/home/user/code-mode/dist/index.js"],
    "readable": ["/home/user/code-mode"]
  }
}
```

## Add a case

Cases are JSON in `cases/`. `types.ts` documents every field.

- `project` names a folder in `projects/`. Its files end in `.fixture`, which the sandbox drops. `files` adds to them and `dirty` leaves edits uncommitted.
- `turns` are the user's messages, sent one at a time.
- `commands` answers programs that would reach outside the sandbox. A reply can take `seconds`, write files, or change what later calls say with `setState`. Unlisted programs are missing.
- `t3` answers T3's tools. `t3_background_wait` runs T3's own handler against the thread's real background tasks.
- `checks` look at commands, tool calls, commits, files and replies. `judge` asks a small model a yes-or-no question; use it only when a pattern can't decide.

Run the case on the text before your fix, where it must fail, and after it, where it must pass. `--suite <dir>` runs a folder of your own with the same `cases/` and `projects/`, for cases that can't be public.

## The sandbox

Every sample gets its own home, project and local git remote under a temporary folder. `sandbox-exec` hides your home folder, denies writes outside the sample and lets the network reach only the eval's own server. That server forwards model calls and adds the login, so no credential enters the sandbox. A `/tmp` path in a command points at the sample's own temp folder.
