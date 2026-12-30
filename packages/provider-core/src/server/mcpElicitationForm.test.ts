import { describe, expect, it } from "vite-plus/test";
import { buildUrlElicitationQuestion, parseMcpElicitationForm } from "./mcpElicitationForm.ts";

describe("mcpElicitationForm", () => {
  it("validates string formats, minLength/maxLength, numbers, and defaults", () => {
    const form = parseMcpElicitationForm(
      {
        type: "object",
        required: ["email", "endpoint", "date", "retries"],
        properties: {
          email: { type: "string", format: "email", default: "ops@example.com" },
          endpoint: { type: "string", format: "uri", minLength: 8, maxLength: 64 },
          date: { type: "string", format: "date" },
          retries: { type: "integer", minimum: 1, maximum: 5, default: 3 },
        },
      },
      "Configure webhook",
    );
    expect(form).toBeDefined();
    expect(form!.questions.map((q) => q.inputFormat)).toEqual(["email", "uri", "date", "integer"]);
    expect(form!.questions[0]!.initialAnswer).toBe("ops@example.com");
    expect(form!.questions[3]!.initialAnswer).toBe("3");

    expect(
      form!.content({
        email: "not-an-email",
        endpoint: "https://hooks.example.com/v1",
        date: "2026-07-28",
        retries: "3",
      }),
    ).toBeUndefined();

    expect(
      form!.content({
        email: "ops@example.com",
        endpoint: "https://hooks.example.com/v1",
        date: "2026-07-28",
        retries: "99",
      }),
    ).toBeUndefined();

    expect(
      form!.content({
        email: "ops@example.com",
        endpoint: "https://hooks.example.com/v1",
        date: "2026-07-28",
        retries: "3",
      }),
    ).toEqual({
      email: "ops@example.com",
      endpoint: "https://hooks.example.com/v1",
      date: "2026-07-28",
      retries: 3,
    });
  });

  it("builds URL elicitation questions only for http/https URLs", () => {
    expect(
      buildUrlElicitationQuestion({ message: "bad", url: "javascript:alert(1)" }),
    ).toBeUndefined();
    expect(
      buildUrlElicitationQuestion({ message: "bad", url: "file:///etc/passwd" }),
    ).toBeUndefined();

    const q = buildUrlElicitationQuestion({
      message: "Sign in to GitHub",
      url: "https://github.com/login/oauth",
      serverName: "github",
    });
    expect(q).toBeDefined();
    expect(q!.questions[0]!.url).toBe("https://github.com/login/oauth");
    expect(q!.questions[0]!.options.map((o) => o.value)).toEqual(["accept", "decline", "cancel"]);
    expect(q!.respond({ [q!.questions[0]!.id]: "accept" })).toEqual({ action: "accept" });
    expect(q!.respond({ [q!.questions[0]!.id]: "decline" })).toEqual({ action: "decline" });
  });
});
