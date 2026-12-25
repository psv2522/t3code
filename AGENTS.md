# T3 Code

T3 Code is a minimal GUI for coding agents. A Node WebSocket server connects web, desktop, and mobile clients to provider CLIs and SDKs.

You can think of T3 Code as an open source "bring-your-own-subscription" alternative to apps like Claude Desktop, Codex App, Cursor Glass and Conductor.

## What makes T3 Code special?

We have over 500,000 users who love T3 Code. It's important we maintain the things they love as we continue to iterate on the product. Here's a brief list of the things we can never compromise on.

### 1. Open at the core

T3 Code is truly open. We share our roadmap, we share how we think about things, and of course we share all our code. A large number of our users run forks (our MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](TRADEMARK.md)). We work in the open, and should strive to stay that way.

### 2. Performance without compromise

Lots of apps have gotten bogged down with bad tech decisions and "slop". We have not, and we're proud of the performance of T3 Code. We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.

### 3. Remote ready

The architecture of T3 Code's websocket layer (`t3`) enables a lot of awesome remote features. These have become core to the product. Whether users are connecting directly over their local network, using Tailscale, or leaning in fully with T3 Connect (our tunnel solution, also in this repo), we need to make sure new features are properly supported.

### 4. Multi-surface

T3 Code has 3 key app surfaces: **web**, **desktop**, and **mobile**.

**Web** is kind of two surfaces, as we have the public facing "app.t3.codes" as well as locally hosting the web app through the `t3` command. Both need to be supported by all new features where reasonable.

**Desktop** is the main surface most users install first. It's a full Electron app that bundles the server runner as well. The desktop app can also be used as the host server, allowing remote connections from app.t3.codes or the mobile app.

**Mobile** is a React Native app for both iOS and Android, available on the App Store and Google Play. The mobile app allows for connecting to any T3 Code server to control work remotely.

## A note from Theo

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most T3 Code contributions will come from T3 Code itself, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the T3 Code instance that the contributor is using.

## Before you propose or ship

- **Fix the cause before adding UI.** Try a better default, automatic detection, or removing the confusing state. Don't propose new steps, settings, warnings or badges unless asked. Honest errors and a warning before deleting data are fine. Never make the everyday view worse for a rare case.
- **Protect the core paths:** startup, opening a thread, sending a message, starting a turn, streaming. If the normal case now waits on anything new, time it before and after in a repo the size of this one and put both numbers in the PR. A rare bug does not justify a delay on every message.
- **Protect mobile updates and GitHub quota.** Before you call a PR ready, check whether it changes the `apps/mobile` native fingerprint or makes more GitHub requests. If it does, say so first.
- **Don't kill the user's work.** Restarting a provider session can kill dev servers, databases and jobs. Before a restart the user didn't ask for (compaction, suggestions, updates, cleanup), check for them and skip it if any are running.
- **Don't bury the cost.** Right after the problem and fix, say what gets slower, restarts, disappears, changes by default, or went untested on a main path. Use plain words. If there is nothing, add nothing.
- **Trust the model.** Give agents the goal, context and tools, and try the simplest instruction first. Add prompt rules, output repair or restrictions only for a failure you have seen in a current model.
- **Keep the diff the size of the ask.** If it doubles, stop, look for a simpler design, and tell the developer. Fix review findings a real user would hit, plus data loss and your own regressions. Decline the rest with a reason. Never edit review rules to pass review.
- **Don't rewrite Theo's words.** If `git blame` shows Theo last touched any copy (docs, FAQ, descriptions), warn the contributor and get Theo's approval before changing it. Removals are usually fine, but be careful.
- **Finish the job.** "Revert it" includes opening the PR, with no screenshots. If it isn't clear what to revert, ask first. Say "fixed" only after you saw it fail and then pass. If a change touches saved data or sign-in, test it on a copy of an existing install.

## Protect the running app

Use your judgment on defaults. If the developer's request conflicts with a rule here, follow the request and say which rule you broke. Still ask before losing data, opening a security hole, touching the live install, publishing a release, or changing other people's PRs.

- Keep `~/.t3/userdata` read-only. Never serve from it, clean it up or symlink it into dev. Copy settings or secrets only when needed. Linked worktrees seed automatically from small databases.
- For fresh history, stop the target dev server and check disk space first. Migration replaces the destination database with a filtered snapshot of `statev2.sqlite`. In a linked worktree, run `vp run migrate-dev-db`. In a plain clone or main checkout, run `vp run migrate-dev-db --base-dir .t3` then `vp run dev --home-dir .t3` from the repo root.
- Keep servers, Metro and builds attached to your shell unless asked otherwise. Use the harness stop command (`vp` may leave children running). Never kill by name, path or pattern. Only kill a PID captured at launch or, on Linux, the owner of your port from `ss -H -ltnp` after verifying `/proc/<pid>/cwd` is your worktree.
- Bound ad hoc build, bundle and replay loops. On Linux use `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>`. Where unavailable, cap item count and runtime. After exit 137, shrink the job before retrying.
- **Do not hijack Tailscale Serve.** An agent shell can inherit `T3CODE_TAILSCALE_SERVE=true` from the background service it runs under, so any server you start there repoints the machine's Serve mapping on port 443 at your throwaway port, and the user's saved environment then fails with an environment ID mismatch. Start every dev or sandbox server with `T3CODE_TAILSCALE_SERVE=false` (`T3CODE_TAILSCALE_SERVE=false vp run dev`, `T3CODE_TAILSCALE_SERVE=false node apps/server/src/bin.ts serve …`), never pass `--tailscale-serve` yourself, and check `tailscale serve status` after stopping it. If 443 no longer points at the real server, restore it with `tailscale serve --bg --https=443 http://127.0.0.1:3773` and tell the user.

## Working locally

- Wait while `.t3/setup-running` names a live PID. Never race installs. Check `.t3/setup-failed` for errors. If no `.t3/setup-*` marker exists, run `vp i`. Put extra worktrees next to this one and remove them when done.
- [Dev setup, ports and auth](docs/operations/00_development.md). Keep browser dev single-origin for remote users. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset.
- To share, run `vp run dev --share --home-dir .t3` from the repo root and give the user the full `pairingUrl:` unopened. Never consume their link or configure `tailscale serve` manually. Mint a replacement with `node apps/server/src/bin.ts pair --base-dir .t3` from the same root.

## Hit every surface

The most common defect here is fixing only the path you tested.

- Ship user-visible changes together on web, desktop (Electron wraps web), `apps/mobile` and `apps/mobile-nitro`. Follow [client parity](docs/internals/18_client-parity.md). Only platform-specific work or a missing existing feature excuses an omission. Never defer a client on a new feature. Core shortcuts include iPad hardware keyboards on both mobile clients.
- Check chat, Settings, command palette and keybindings. Every way in needs a way out and a way to see it (snooze, find snoozed threads, unsnooze). Check local, remote, relay and tunnel use across devices and environments.
- Decide support for each [provider adapter](docs/internals/03_providers.md). Gate behavior on capabilities and keep accounts separate by provider instance.
- Put non-rendering client logic in `packages/client-runtime` even for one client. Search the runtime and every app for copies and fix them together.
- Add each command field to both the wire schema in `packages/contracts` and the matching MCP input. Expose user commands through a shared service reachable by MCP and scheduled tasks.
- [Translate UI changes](docs/internals/14_i18n.md). Run `vp run i18n:generate` in each affected app (`apps/web`, `apps/desktop`, or `apps/mobile` for both mobile clients). Translate the catalogs and run `vp run i18n:check` at the root. Marketing uses `apps/marketing/src/i18n`.

## Taste

Consult the [internal docs](docs/README.md#internals) for unfamiliar constraints or when crossing a trust boundary.

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb. Prefer inferred types. Avoid `any`.
- Keep contracts to schemas and small derived helpers. Use `packages/shared` subpath exports for server/client utilities. No barrel exports in `packages/shared`.
- In `apps/server`, keep transport handlers thin. Use [Effect services](docs/internals/02_effect-services.md) with `Effect.fn("Service.operation")`. For Effect API questions see `.repos/effect/LLMS.md`. Never edit or import vendored `.repos/` references. For sparse checkouts use `git show origin/main:.repos/<path>`.
- Client mutations use `createEnvironmentRpcCommand`. Declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI with `permissionAtom` and enforce access on the server. Keep raw RPC clients inside `rpc/`.
- [Web UI primitives](docs/internals/10_web-ui.md) own their styling. Derive state during render and act in handlers. Reserve effects for external synchronization and explain each with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`. Avoid continuously repainting animations. They peg the GPU on high-refresh displays.
- Read [SECURITY.md](SECURITY.md) before audits or report triage. For auth, MCP, guest links and assets, check the [trust boundaries](docs/internals/04_environment-auth.md).

## Verifying

- Run `vp test run <files>` and `vp run check <paths>`. Omitting paths checks the entire workspace (~12 GB RAM). Plain `vp lint` and `vp check` fail on the `effecttsgo` plugin. Run Effect snippets from the owning package. Before pushing run `vp run check:changed`. Leave repo-wide checks to CI unless asked.
- Prove every fix. Keep tests only for [realistic, consequential regressions](docs/internals/15_testing.md#what-to-test) missed by existing checks. Extend existing coverage at one layer. Avoid standalone test files for single fixes. Cosmetic polish needs captures only. Keep focused coverage for orchestration, persistence, auth, git safety and provider protocols. Drain async work without sleeps or polling. Use [browser tests](docs/internals/15_testing.md#web-browser-tests) only for behavior that needs a browser. For real-app proof see [Scenarios](docs/internals/15_testing.md#scenarios).
- For visible changes the primary agent walks the integrated flow in a real client, inspects layout and interactions, and fixes rough edges. Use `test-t3-app` or `test-t3-mobile`. Subagents never launch dev servers. Run `vp run mobile:install <ios|android> [device-id]` before Metro. Use free Replay (dev) unless the behavior requires a real provider, then choose its cheapest suitable model.
- Before changing model-facing instructions, MCP descriptions or schemas, or generated titles, read [evals/README.md](evals/README.md) and run the relevant evals. For behavior bugs add a case that fails before the fix and passes afterward.

## Pull requests

- Only open a PR when asked. "Revert it", "ship it" and "get this in" count as asking. One request, one PR unless asked to split. Check `git remote get-url origin` before forge commands and use the matching tools. See [contribution policy](CONTRIBUTING.md#one-problem).
- Use a plain conventional title and the [PR template](.github/pull_request_template.md), including **Surfaces**, verification and model/harness credit. Capture before/after images for UI changes, except reverts, and a short video for motion or timing. Upload PR evidence to GitHub. Never commit PR-only assets.
- End commit messages with all `Co-authored-by` lines together: no blank line between them, nothing after them. GitHub drops the credit of any line outside the last paragraph.
- When babysitting, call `watch_pull_request` and end the turn. Never poll. Verify findings against source, fix real ones and explain dismissals. Stay quiet until something changes. Stop when bots are green on the latest commit.

## Documentation

Correct outdated guidance in place. Most changes need no new docs.

- Keep `docs/internals/` for durable decisions, cross-component constraints and traps the code can't explain. Link to source. Skip field lists, control flow, file catalogs and PR summaries. Comment only on a constraint the code cannot show (1–4 lines).
- `docs/user/` helps users accomplish tasks. Maintainer runbooks belong in `docs/operations/`. Track work in issues or project items. Keep plans, research and scratch files outside the worktree.

## p2code: the owner's build

This checkout carries `p2code/custom` on the public GitHub fork `psv2522/t3code` of `pingdotgg/t3code`. The owner builds it themselves and runs it as their own T3 Code: custom server as the background service plus a custom desktop app. Changes made here are for the owner's own use.

### Branches and remotes

- `origin` is `git@github.com:pingdotgg/t3code.git`; `fork` is `git@github.com:psv2522/t3code.git`.
- Local `main` only mirrors `origin/main` (fast-forward only). Never commit to it.
- Branches for upstream PRs start from `main`, are pushed to `fork`, and never contain `p2code/custom` commits.
- All custom work lives on `p2code/custom`, always rebased onto `main`. It is pushed with `--force-with-lease`.
- The carried stack is whatever `git log --oneline main..p2code/custom` lists: the p2code scripts and update flow, plus server, web, desktop and mobile changes. Drop a carried commit once upstream ships the equivalent.
- Dependency bumps live in one `build(deps): bump carried dependencies` commit at the top of the stack. Fold new bumps into it (`git commit --fixup` plus `git rebase -i --autosquash main`) instead of adding commits, so a sync hits at most one lockfile conflict. Majors are carried too; in its conflicts keep the higher version of each package.
- After the rebase, `scripts/p2code-deps-guard.py <pre-rebase> HEAD` compares lockfiles. A version the branch carried above upstream that the rebase lowered, or a second copy of any `prosemirror-*` package (two copies break the composer), stops the update, resets the branch to its pre-rebase head, and goes to the conflict thread like a conflict. Pin a duplicated package with an override in `pnpm-workspace.yaml`.
- GitHub Actions are disabled on the fork. Do not re-enable them.
- Keep custom changes small and local so rebasing stays cheap. The sync enables `rerere` and continues past a stop only when recorded resolutions cover every conflict or `pnpm-lock.yaml` is the only one, which it regenerates from upstream's copy; it also keeps the removed command palette browser tests and git driver tests (`GitVcsDriverCore.test.ts`) deleted, and prints each auto-resolution. Any other conflict aborts the sync and lists the files. Resolve by hand with `cd ~/Personal/Coding/t3code && git rebase main`; rerere records that resolution for the next sync.

### Commands

`p2code` is a zsh function in `~/.zshrc` that wraps the scripts. Open a new shell or `source ~/.zshrc` to pick it up.

- `p2code update`: sync, rebase, check, push, build, install. Installs without a confirmation prompt, since the sidebar flow cannot answer one. Flags: `--sync-only`, `--no-install`, `--no-push`, `--force`, `--android`, `-v/--verbose`.
- `p2code build` / `p2code install [--yes]` / `p2code rollback [--yes]` / `p2code setup-signing` / `p2code prune [--dry-run]` / `p2code version` / `p2code cd` / `p2code help`.
- Output is one line per step. Full output goes to `~/.p2code/{sync,build,install,rollback}.log`; failures print the log tail and path. `-v` or `P2CODE_VERBOSE=1` shows everything.

Update flow, build, install, rollback and Android APK details: [docs/operations/p2code.md](docs/operations/p2code.md). Read it before touching `scripts/p2code*.sh`, the update flow or a build.

### Rules for agents

- Never run `p2code install`, `p2code rollback`, `p2code update` (without `--no-install`), or `t3 update`/service restarts from inside T3 Code: agent sessions run under the background server that those commands restart and the desktop app they quit (`scripts/p2code.sh in-t3` detects this). The exception is `scripts/p2code-update.sh --launch`, which hands the whole update, install included, to launchd outside T3's process tree. Run it when the owner asks you to update (add `--relaunch` to reopen the desktop app), do not stop at a build, and check on it with `scripts/p2code-update.sh --status`. Only the conflict or fix thread adds `--resume`.
- Before you push, run `vp run check:changed fork/p2code/custom`, not the bare command above. A bare run compares with `main`, so it checks the whole carried stack. After a rebase you have not pushed, pass the commit your work starts on instead.
- For a build without an install, run `p2code update --no-install` and tell the owner to run `p2code install` in a plain terminal.
- Never use `sudo`; the scripts refuse to run as root. A root run creates a second T3 installation and root-owned files.
- Commit before building. The build refuses a dirty tree. Do not run a build while rebasing or switching branches; the build reads the working tree.
- Do not edit `scripts/p2code*.sh` while a run is in flight. Bash reads scripts incrementally and a mid-run change causes bogus syntax errors. Keep `main "$@"; exit $?` at the end of `p2code.sh` and the outer brace group with `exit 0` in `p2code-update.sh`.
- Do not add database migrations or change relay contracts (`packages/contracts` relay surface, `infra/relay`) unless the owner asks. Migrations collide with upstream numbering, and the relay is T3's own service.
- Use `pnpm` and `vp`, not `npm`. Tooling matches upstream: vite-plus comes from upstream's catalog (do not bump it here) and pnpm from `packageManager`. The owner's shell sets `pnpm_config_pm_on_fail=ignore`, which runs the global pnpm 12; `scripts/p2code-lib.sh` exports `download` instead. Set the same before `vp i` or regenerating `pnpm-lock.yaml` by hand. Node stays ours: the pointer-compressed build.
- "Browser" means T3 Code's in-app browser (the `mcp__t3-code__preview_*` tools), not Chrome. Use Chrome only when the owner names it. Before giving up on a Chrome task because the extension looks disconnected, check whether Chrome is running (`pgrep -x "Google Chrome"`). If it is not, open it (`open -a "Google Chrome"`), wait a moment, and retry before stopping.
- To inspect T3's state, use the `t3` CLI first (for example `t3 auth session list`), before reading its SQLite or data files under `~/.t3`.
- This Mac has no `ss` and no `/proc`, so the port-owner check in "Protect the running app" cannot run as written. Find your port's listener with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, and confirm its working directory is your worktree with `lsof -a -p <pid> -d cwd -Fn` before you kill it.
- Match the owner's commit style (Conventional Commits). Prefer no code comments unless a future editor would be misled without one.
