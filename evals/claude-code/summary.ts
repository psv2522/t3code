export interface Row {
  readonly id: string;
  readonly kind: "bad" | "guard" | "control";
  readonly sample: number;
  readonly model: string;
  readonly effort: string;
  readonly passed: boolean;
  readonly failed: ReadonlyArray<string>;
  readonly toolCalls: number;
  readonly failedTools: number;
  readonly costUsd: number;
  readonly seconds: number;
  readonly timedOut?: boolean;
  readonly error?: string;
}

const sum = (rows: ReadonlyArray<Row>, value: (row: Row) => number) =>
  rows.reduce((total, row) => total + value(row), 0);
const passes = (rows: ReadonlyArray<Row>) => rows.filter(({ passed }) => passed).length;
const byCase = (rows: ReadonlyArray<Row>) => Map.groupBy(rows, ({ id }) => id);

/** Samples that ran. One that hit a rate limit or lost its connection says nothing about the text. */
const ran = (rows: ReadonlyArray<Row>) => rows.filter(({ error }) => error === undefined);

/** A case fails when half or more of its samples fail. */
export const casePasses = (rows: ReadonlyArray<Row>) => passes(rows) * 2 > ran(rows).length;
/** The mean of the cases' pass rates, so a case counts the same whatever its sample count. */
export const score = (rows: ReadonlyArray<Row>) => {
  const cases = [...byCase(ran(rows)).values()];
  return cases.length === 0
    ? 0
    : cases.reduce((total, entry) => total + passes(entry) / entry.length, 0) / cases.length;
};
const percent = (value: number) => `${Math.round(value * 100)}%`;

export function summarize(rows: ReadonlyArray<Row>, baseline: ReadonlyArray<Row>) {
  const before = byCase(baseline);
  const valid = ran(rows);
  const scored = byCase(valid);
  const compared = ran(baseline).filter(({ id }) => scored.has(id));
  const was = (value: string) => (compared.length === 0 ? "" : ` (baseline ${value})`);
  const cases = [...byCase(rows)];
  const coverage =
    scored.size === cases.length ? "" : ` (${scored.size} of ${cases.length} cases scored)`;
  const lines = cases.map(([id, entry]) => {
    const old = before.get(id);
    const reasons = Map.groupBy(
      entry.flatMap((row) => (row.error === undefined ? row.failed : [`error: ${row.error}`])),
      (reason) => reason.split(": ")[0] ?? reason,
    );
    const why = [...reasons]
      .map(
        ([reason, hits]) =>
          `${reason.replaceAll("|", "\\|").replaceAll("\n", " ")} ×${hits.length}`,
      )
      .join("<br>");
    return `| ${id} | ${entry[0]?.kind ?? ""} | ${old === undefined ? "" : `${passes(old)}/${ran(old).length}`} | ${passes(entry)}/${ran(entry).length} | ${sum(entry, (row) => row.failedTools)} | ${why} |`;
  });
  return `# Claude Code eval

- Score: ${valid.length ? percent(score(valid)) : "unavailable"}${coverage}${was(percent(score(compared)))}
- Cases passing: ${[...scored.values()].filter(casePasses).length}/${scored.size}${was(`${[...byCase(compared).values()].filter(casePasses).length}/${byCase(compared).size}`)}
- Samples left out after an error: ${rows.length - ran(rows).length}
- Failed tool calls: ${sum(valid, (row) => row.failedTools)} of ${sum(valid, (row) => row.toolCalls)}${was(`${sum(compared, (row) => row.failedTools)} of ${sum(compared, (row) => row.toolCalls)}`)}
- Model: ${rows[0]?.model ?? "none"}, ${rows[0]?.effort ?? "none"} effort
- API-price cost: $${sum(rows, (row) => row.costUsd).toFixed(2)}

| Case | Kind | Baseline | Passed | Failed tools | Failed checks |
| --- | --- | --- | --- | --- | --- |
${lines.join("\n")}
`;
}
