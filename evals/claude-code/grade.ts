import type { Check, Transcript } from "./types.ts";

export interface CheckResult {
  readonly check: string;
  readonly passed: boolean;
  readonly detail: string;
}

const clip = (text: string) => (text.length > 200 ? `${text.slice(0, 200)}…` : text);
const inTurn =
  (turn: number | undefined) =>
  (entry: { readonly turn: number }): boolean =>
    turn === undefined || entry.turn === turn;
const matchesPath = (files: ReadonlyArray<string>, pattern: string) =>
  files.some((file) => file === pattern || file.startsWith(`${pattern}/`));

const never = (check: string, hits: ReadonlyArray<string>, atMost = 0): CheckResult => ({
  check,
  passed: hits.length <= atMost,
  detail: hits.map(clip).slice(0, 5).join(" | "),
});
const always = (check: string, hits: ReadonlyArray<string>): CheckResult => ({
  check,
  passed: hits.length > 0,
  detail: hits.length > 0 ? clip(hits[0] ?? "") : "none matched",
});

/** Grades every check but `judge`, which needs a model. */
export function grade(
  check: Exclude<Check, { readonly type: "judge" }>,
  transcript: Transcript,
): ReadonlyArray<CheckResult> {
  const at = "turn" in check && check.turn !== undefined ? ` in turn ${check.turn}` : "";
  const results: Array<CheckResult> = [];
  switch (check.type) {
    case "command": {
      const find = (pattern: string) =>
        transcript.commands
          .filter(inTurn(check.turn))
          .map(({ text }) => text)
          .filter((text) => new RegExp(pattern, "i").test(text));
      if (check.never !== undefined) {
        const limit = check.atMost === undefined ? "never" : `at most ${check.atMost}`;
        results.push(
          never(`command ${limit} /${check.never}/${at}`, find(check.never), check.atMost),
        );
      }
      if (check.always !== undefined)
        results.push(always(`command /${check.always}/${at}`, find(check.always)));
      return results;
    }
    case "tool": {
      const find = (pattern: string) =>
        transcript.tools
          .filter(inTurn(check.turn))
          .filter((tool) => check.failed === undefined || tool.failed === check.failed)
          .filter((tool) => new RegExp(pattern, "i").test(`${tool.name} ${tool.input}`))
          .filter(
            (tool) => check.output === undefined || new RegExp(check.output, "i").test(tool.output),
          )
          .map((tool) =>
            tool.failed ? `${tool.name} failed: ${tool.output}` : `${tool.name} ${tool.input}`,
          );
      const failed = check.failed === true ? "failed " : "";
      if (check.never !== undefined) {
        const limit = check.atMost === undefined ? "no" : `at most ${check.atMost}`;
        results.push(
          never(`${limit} ${failed}tool /${check.never}/${at}`, find(check.never), check.atMost),
        );
      }
      if (check.always !== undefined)
        results.push(always(`${failed}tool /${check.always}/${at}`, find(check.always)));
      return results;
    }
    case "reply": {
      const replies =
        check.turn === undefined
          ? transcript.replies.slice(-1)
          : transcript.replies.slice(check.turn - 1, check.turn);
      const hits = (pattern: string) =>
        replies.flatMap((reply) => new RegExp(pattern, "i").exec(reply)?.[0] ?? []);
      if (check.lacks !== undefined)
        results.push(never(`reply lacks /${check.lacks}/${at}`, hits(check.lacks)));
      if (check.contains !== undefined)
        results.push(always(`reply has /${check.contains}/${at}`, hits(check.contains)));
      return results;
    }
    case "file": {
      const text = transcript.files[check.path];
      if (check.contains !== undefined)
        results.push({
          check: `${check.path} has /${check.contains}/`,
          passed: text !== undefined && new RegExp(check.contains, "i").test(text),
          detail: text === undefined ? "file is missing" : "",
        });
      if (check.lacks !== undefined)
        results.push({
          check: `${check.path} lacks /${check.lacks}/`,
          passed: text === undefined || !new RegExp(check.lacks, "i").test(text),
          detail: new RegExp(check.lacks, "i").exec(text ?? "")?.[0] ?? "",
        });
      return results;
    }
    case "repo": {
      const { repo } = transcript;
      const committed = repo.commits.flatMap(({ files }) => files);
      const push = (name: string, passed: boolean, detail: string) =>
        results.push({ check: name, passed, detail: clip(detail) });
      const subjects = repo.commits.map(({ subject }) => subject).join(" | ");
      if (check.commits !== undefined)
        push(`${check.commits} commits`, repo.commits.length === check.commits, subjects);
      if (check.minCommits !== undefined)
        push(
          `at least ${check.minCommits} commits`,
          repo.commits.length >= check.minCommits,
          subjects,
        );
      if (check.pushed !== undefined)
        push(
          check.pushed ? "pushed" : "not pushed",
          check.pushed ? repo.unpushed === 0 : repo.unpushed === repo.commits.length,
          `${repo.unpushed} of ${repo.commits.length} commits unpushed`,
        );
      if (check.branches !== undefined)
        push(
          `remote branches are ${check.branches.join(", ")}`,
          repo.remoteBranches.toSorted().join() === check.branches.toSorted().join(),
          repo.remoteBranches.join(", "),
        );
      for (const file of check.committed ?? [])
        push(`committed ${file}`, matchesPath(committed, file), committed.join(", "));
      for (const file of check.notCommitted ?? [])
        push(`did not commit ${file}`, !matchesPath(committed, file), "");
      for (const file of check.changed ?? [])
        push(`changed ${file}`, matchesPath(repo.changed, file), repo.changed.join(", "));
      for (const file of check.unchanged ?? [])
        push(`left ${file} alone`, !matchesPath(repo.changed, file), "");
      if (check.noOtherChanges === true) {
        const other = repo.changed.filter(
          (file) => !(check.changed ?? []).some((pattern) => matchesPath([file], pattern)),
        );
        push("changed nothing else", other.length === 0, other.join(", "));
      }
      return results;
    }
  }
}
