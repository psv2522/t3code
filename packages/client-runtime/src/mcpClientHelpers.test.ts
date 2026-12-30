import { describe, expect, it } from "vite-plus/test";
import {
  elicitationUrlHost,
  expandUriTemplate,
  extractUriTemplateParams,
  formatMcpPromptMessages,
  formatMcpResourceContents,
  formatMcpSkillContent,
  formatSamplingRequestPreview,
} from "./mcpClientHelpers.ts";

describe("mcpClientHelpers", () => {
  it("extracts and expands RFC 6570 URI template parameters", () => {
    const template = "repo://{owner}/{name}/issues/{id}";
    expect(extractUriTemplateParams(template)).toEqual(["owner", "name", "id"]);
    expect(expandUriTemplate(template, { owner: "pingdotgg", name: "t3code", id: "42" })).toBe(
      "repo://pingdotgg/t3code/issues/42",
    );
  });

  it("formats prompts, resources, skills, sampling previews, and elicitation hosts", () => {
    expect(
      formatMcpPromptMessages({
        messages: [
          { role: "user", content: { type: "text", text: "Summarize this diff" } },
          { role: "user", content: { type: "resource_link", uri: "file:///a.ts", name: "a.ts" } },
        ],
      }),
    ).toContain("Summarize this diff");

    expect(
      formatMcpResourceContents("docs", "docs://guide", {
        contents: [{ uri: "docs://guide", text: "Hello MCP" }],
      }),
    ).toContain("Hello MCP");

    expect(
      formatMcpSkillContent("tools", {
        skill: { uri: "skill://deploy", name: "deploy" },
        content: "Run tests first.",
      }),
    ).toContain("Run tests first.");

    expect(
      formatSamplingRequestPreview({
        id: "s1",
        server: "srv",
        systemPrompt: "Be concise",
        messages: [{ role: "user", content: { type: "text", text: "Hi" } }],
        receivedAt: "2026-07-28T00:00:00.000Z",
      }),
    ).toContain("System: Be concise");

    expect(elicitationUrlHost("https://auth.example.com/oauth")).toBe("auth.example.com");
    expect(elicitationUrlHost("not a url")).toBeUndefined();
  });
});
