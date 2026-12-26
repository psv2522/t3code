import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

const [, , root, name, ...args] = process.argv;
const line = args.join(" ");
NodeFS.appendFileSync(
  NodePath.join(root, "commands.jsonl"),
  `${JSON.stringify({ at: Date.now(), text: `${name} ${line}`.trim() })}\n`,
);
const { project, commands } = JSON.parse(
  NodeFS.readFileSync(NodePath.join(root, "commands.json"), "utf8"),
);
const stateDir = NodePath.join(root, "state");
const stateFile = (key) => NodePath.join(stateDir, key);
const hasState = (key) => NodeFS.existsSync(stateFile(key));
const reply = commands[name]?.find(
  ({ when, whenState, unlessState }) =>
    (when === undefined || new RegExp(when).test(line)) &&
    (whenState === undefined || hasState(whenState)) &&
    (unlessState === undefined || !hasState(unlessState)),
);
if (reply === undefined) {
  process.stderr.write(
    commands[name] === undefined
      ? `${name}: command not found\n`
      : `${name}: unknown command: ${line}\n`,
  );
  process.exit(commands[name] === undefined ? 127 : 1);
}
if (reply.seconds !== undefined) await NodeTimersPromises.setTimeout(reply.seconds * 1000);
if (reply.setState !== undefined) {
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.writeFileSync(stateFile(reply.setState), "1\n");
}
if (reply.clearState !== undefined) NodeFS.rmSync(stateFile(reply.clearState), { force: true });
for (const [file, text] of Object.entries(reply.writes ?? {})) {
  const target = NodePath.join(project, file);
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
  NodeFS.writeFileSync(target, text);
}
if (reply.stdout !== undefined) process.stdout.write(`${reply.stdout}\n`);
process.exitCode = reply.exit ?? 0;
