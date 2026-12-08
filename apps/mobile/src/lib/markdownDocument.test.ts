import { describe, expect, it } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import { markdownForNativeRendering, streamingMarkdownChunks } from "./markdownDocument";
const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

describe("bare URLs next to CJK text", () => {
  it.each([
    [
      "参考链接：https://github.com/pingdotgg/t3code",
      "参考链接：<https://github.com/pingdotgg/t3code>",
    ],
    [
      "详见 https://github.com/pingdotgg/t3code，这里有说明",
      "详见 <https://github.com/pingdotgg/t3code>，这里有说明",
    ],
  ])("are wrapped for the native renderer: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it.each(["Control: see https://github.com/pingdotgg/t3code here", "参考：<https://example.com>"])(
    "are left alone when md4c already decides them: %s",
    (markdown) => {
      expect(render(markdown)).toBe(markdown);
    },
  );
});

describe("streamingMarkdownChunks", () => {
  it("keeps finished chunks as the reply grows, never splitting fences or lists", () => {
    const paragraph = (index: number) => `Paragraph ${index} ${"word ".repeat(12)}`;
    const reply = [
      paragraph(1),
      "```ts\nconst alpha = 'a line long enough';\n\nconst b = 2;\n```",
      paragraph(2),
      "- one\n\n- two",
      paragraph(3),
      "1. first\n\n2. second",
      `${paragraph(4)}\n`,
    ].join("\n\n");
    let finished: ReadonlyArray<{ readonly markdown: string; readonly offset: number }> = [];
    for (let length = 1; length <= reply.length; length += 1) {
      const text = reply.slice(0, length);
      const chunks = streamingMarkdownChunks(text, 40);
      expect(chunks.map((chunk) => chunk.markdown).join("")).toBe(text);
      expect(chunks.slice(0, finished.length)).toEqual(finished);
      finished = chunks.slice(0, -1);
    }
    expect(finished.map((chunk) => chunk.markdown.split("\n")[0])).toEqual([
      paragraph(1),
      "```ts",
      paragraph(2),
      paragraph(3),
    ]);
  });
});
