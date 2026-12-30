import type {
  McpClientGetPromptResult,
  McpClientGetSkillResult,
  McpClientReadResourceResult,
  McpLogLevel,
  McpSamplingRequestEntry,
} from "@t3tools/contracts/mcpClient";
import * as Predicate from "effect/Predicate";

export const MCP_LOG_LEVELS: ReadonlyArray<McpLogLevel> = [
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
];

export type McpInspectorTab =
  | "prompts"
  | "resources"
  | "tasks"
  | "skills"
  | "events"
  | "roots"
  | "sampling"
  | "logs";

export function formatMcpPromptMessages(result: McpClientGetPromptResult): string {
  const parts: Array<string> = [];
  for (const msg of result.messages) {
    const content = msg.content;
    if (typeof content === "string") {
      parts.push(content);
      continue;
    }
    if (Predicate.isObject(content)) {
      if (content.type === "text" && typeof content.text === "string") {
        parts.push(content.text);
      } else if (content.type === "resource" && Predicate.isObject(content.resource)) {
        const uri = typeof content.resource.uri === "string" ? content.resource.uri : "";
        const text = typeof content.resource.text === "string" ? content.resource.text : "";
        parts.push(text ? `[Resource ${uri}]\n${text}` : `[Resource ${uri}]`);
      } else if (content.type === "resource_link" && typeof content.uri === "string") {
        parts.push(
          `[Resource: ${typeof content.name === "string" ? content.name : content.uri} (${content.uri})]`,
        );
      } else if (content.type === "image" && typeof content.mimeType === "string") {
        parts.push(`[Image: ${content.mimeType}]`);
      } else if (content.type === "audio" && typeof content.mimeType === "string") {
        parts.push(`[Audio: ${content.mimeType}]`);
      }
    }
  }
  return parts.join("\n\n").trim();
}

export function formatMcpResourceContents(
  server: string,
  uri: string,
  result: McpClientReadResourceResult,
): string {
  const parts: Array<string> = [];
  for (const entry of result.contents) {
    if (!Predicate.isObject(entry)) continue;
    const itemUri = typeof entry.uri === "string" ? entry.uri : uri;
    if (typeof entry.text === "string") {
      parts.push(`<!-- mcp:${server} ${itemUri} -->\n${entry.text}`);
    } else if (typeof entry.blob === "string") {
      const mime = typeof entry.mimeType === "string" ? entry.mimeType : "application/octet-stream";
      parts.push(
        `[MCP binary resource ${server}:${itemUri} (${mime}, ${entry.blob.length} b64 chars)]`,
      );
    }
  }
  return parts.join("\n\n").trim();
}

export function formatMcpSkillContent(server: string, result: McpClientGetSkillResult): string {
  const header = `[MCP Skill ${server}:${result.skill.name} (${result.skill.uri})]`;
  return result.content ? `${header}\n\n${result.content}` : header;
}

export function extractUriTemplateParams(uriTemplate: string): ReadonlyArray<string> {
  const names: Array<string> = [];
  const seen = new Set<string>();
  for (const match of uriTemplate.matchAll(/\{[+#./;?&]?([^}]+)\}/g)) {
    const raw = match[1] ?? "";
    for (const part of raw.split(",")) {
      const name = part
        .replace(/[*].*$/, "")
        .replace(/:.*$/, "")
        .trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
  }
  return names;
}

export function expandUriTemplate(
  uriTemplate: string,
  values: Readonly<Record<string, string>>,
): string {
  return uriTemplate.replace(/\{([+#./;?&]?)([^}]+)\}/g, (full, op: string, expr: string) => {
    const parts = expr.split(",").map((p) =>
      p
        .replace(/[*].*$/, "")
        .replace(/:.*$/, "")
        .trim(),
    );
    const encoded = parts
      .map((name) => {
        const val = values[name];
        if (val === undefined) return undefined;
        return op === "+" || op === "#" ? val : encodeURIComponent(val);
      })
      .filter((v): v is string => v !== undefined);
    if (encoded.length === 0) return full;
    if (op === "/") return `/${encoded.join("/")}`;
    return `${op === "+" ? "" : op}${encoded.join(",")}`;
  });
}

export function elicitationUrlHost(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  return new URL(url).host;
}

export function formatSamplingRequestPreview(request: McpSamplingRequestEntry): string {
  const lines: Array<string> = [];
  if (request.systemPrompt) {
    lines.push(`System: ${request.systemPrompt}`);
  }
  for (const msg of request.messages) {
    if (!Predicate.isObject(msg)) continue;
    const role = typeof msg.role === "string" ? msg.role : "user";
    const content = msg.content;
    if (typeof content === "string") {
      lines.push(`${role}: ${content}`);
    } else if (
      Predicate.isObject(content) &&
      content.type === "text" &&
      typeof content.text === "string"
    ) {
      lines.push(`${role}: ${content.text}`);
    } else {
      lines.push(`${role}: [non-text content]`);
    }
  }
  return lines.join("\n").trim();
}
