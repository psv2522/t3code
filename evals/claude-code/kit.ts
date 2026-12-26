// oxlint-disable effecttsgo/node-builtin-import -- reads and writes kit files synchronously for sandbox setup
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Tool from "effect/ai/Tool";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";

import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import {
  CLAUDE_PROVIDER,
  claudeCodeModeOptions,
  makeClaudeQueryOptions,
} from "../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import { CODE_MODE_SERVER } from "../../apps/server/src/provider/CodeMode.ts";
import { T3_PREFIX, t3SourceTools, visibleT3Tools } from "../mcp-tool-use/run.ts";

export interface T3ToolText {
  readonly description: string;
  readonly inputSchema: unknown;
}
export interface AdvertisedTool extends T3ToolText {
  readonly name: string;
  readonly annotations: Readonly<Record<string, unknown>>;
  readonly _meta?: unknown;
}

const readText = (file: string) =>
  NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : undefined;
const readJson = (file: string): unknown => {
  const text = readText(file);
  return text === undefined ? undefined : JSON.parse(text);
};

export interface KitSettings {
  /** A Code Mode MCP server to run. Without one, the thread gets Claude Code's own tools. */
  readonly codeMode?: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly readable: ReadonlyArray<string>;
  };
  readonly browser?: boolean;
  readonly device?: boolean;
}

/**
 * A kit is a folder with the text an agent gets, each part an ordinary file to edit:
 * CLAUDE.md, settings.json, skills/, projects/<name>/, system-append.md and t3-tools.json.
 * T3's own text comes from source unless the kit holds a copy.
 */
export function loadKit(dir: string) {
  const settings = (readJson(NodePath.join(dir, "kit.json")) ?? {}) as KitSettings;
  const toolText = (readJson(NodePath.join(dir, "t3-tools.json")) ?? {}) as Readonly<
    Record<string, Partial<T3ToolText>>
  >;
  return {
    dir,
    settings,
    toolText,
    systemAppend: readText(NodePath.join(dir, "system-append.md")),
  };
}
export type Kit = ReturnType<typeof loadKit>;

/** T3's tools as its MCP server lists them, with the kit's text on top. */
export function t3Tools(kit: Kit): ReadonlyArray<AdvertisedTool> {
  const visible = new Set(visibleT3Tools({}).map(({ name }) => name.slice(T3_PREFIX.length)));
  return t3SourceTools
    .filter(({ name }) => visible.has(name))
    .filter(({ name }) => kit.settings.browser === true || !name.startsWith("preview_"))
    .map((tool) => {
      const meta = Context.getOrUndefined(tool.annotations, Tool.Meta);
      return {
        name: tool.name,
        description: Tool.getDescription(tool) ?? "",
        inputSchema: advertisedJsonSchema(tool),
        annotations: {
          title: Context.getOrUndefined(tool.annotations, Tool.Title),
          readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
          destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        },
        ...(meta === undefined ? {} : { _meta: meta }),
        ...kit.toolText[tool.name],
      };
    });
}

/** The options T3 opens a full-access Claude thread with. */
export function threadOptions(input: {
  readonly kit: Kit;
  readonly model: string;
  readonly effort: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly mcpUrl: string;
}) {
  const { kit } = input;
  const { codeMode, browser = false, device = true } = kit.settings;
  const effort: ProviderOptionSelection = { id: "effort", value: input.effort };
  const base = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
      model: input.model,
      options: [effort],
    },
    nativeThreadId: input.sessionId,
    title: "Eval",
    resume: false,
    cwd: input.cwd,
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    agentFeedback: "on-request",
    browserToolsAvailable: browser,
    deviceToolsAvailable: device,
    allowedTools: [`${T3_PREFIX}*`],
    mcpServers: {
      "t3-code": { type: "http", url: input.mcpUrl },
      ...(codeMode === undefined
        ? {}
        : {
            [CODE_MODE_SERVER]: {
              type: "stdio" as const,
              command: codeMode.command,
              args: [...codeMode.args],
            },
          }),
    },
  });
  const options = claudeCodeModeOptions(base) ?? base;
  const prompt = options.systemPrompt;
  if (typeof prompt !== "object" || !("type" in prompt) || prompt.type !== "preset")
    throw new Error("T3 no longer appends its text to Claude Code's preset prompt.");
  return kit.systemAppend === undefined
    ? options
    : { ...options, systemPrompt: { ...prompt, append: kit.systemAppend } };
}

/** Writes the live text into `dir`, ready to edit: the user's Claude home plus T3's own text. */
export function snapshotKit(dir: string, current: Kit) {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? NodePath.join(NodeOS.homedir(), ".claude");
  NodeFS.mkdirSync(dir, { recursive: true });
  const write = (name: string, text: string) =>
    NodeFS.writeFileSync(NodePath.join(dir, name), text);
  const memory = readText(NodePath.join(claudeHome, "CLAUDE.md"));
  if (memory !== undefined) write("CLAUDE.md", memory);
  const skills = NodePath.join(claudeHome, "skills");
  if (NodeFS.existsSync(skills))
    for (const name of NodeFS.readdirSync(skills)) {
      const skill = NodePath.join(skills, name);
      if (NodeFS.existsSync(NodePath.join(skill, "SKILL.md")))
        NodeFS.cpSync(NodeFS.realpathSync(skill), NodePath.join(dir, "skills", name), {
          recursive: true,
          dereference: true,
        });
    }
  // Only settings that change what the agent reads or may do. Hooks and env can hold secrets.
  const settings = (readJson(NodePath.join(claudeHome, "settings.json")) ?? {}) as Record<
    string,
    unknown
  >;
  const kept = ["permissions", "skillOverrides", "pluginConfigs", "attribution", "enableWorkflows"];
  write(
    "settings.json",
    `${JSON.stringify(Object.fromEntries(kept.flatMap((key) => (key in settings ? [[key, settings[key]]] : []))), null, 2)}\n`,
  );
  write("kit.json", `${JSON.stringify(current.settings, null, 2)}\n`);
  const { systemPrompt } = threadOptions({
    kit: { ...current, systemAppend: undefined },
    model: "claude-opus-5-6",
    effort: "high",
    sessionId: "snapshot",
    cwd: "/home/user/code/app",
    mcpUrl: "http://localhost/mcp",
  });
  if (typeof systemPrompt === "object" && "append" in systemPrompt)
    write("system-append.md", systemPrompt.append ?? "");
  write(
    "t3-tools.json",
    `${JSON.stringify(Object.fromEntries(t3Tools({ ...current, toolText: {} }).map(({ name, description, inputSchema }) => [name, { description, inputSchema }])), null, 2)}\n`,
  );
}
