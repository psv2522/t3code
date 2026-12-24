import { expect, it } from "vite-plus/test";

import { formatScript } from "./formatScript.ts";

it("formats scripts that use top-level await and return", async () => {
  await expect(
    formatScript(
      "const r=await tools.bash({command:'ls'});if(!r.ok)return r.stderr;text(r.stdout)",
    ),
  ).resolves.toBe(
    [
      'const r = await tools.bash({ command: "ls" });',
      "if (!r.ok) return r.stderr;",
      "text(r.stdout);",
    ].join("\n"),
  );
});

it("returns code that does not parse unchanged", async () => {
  await expect(formatScript("const a = {;")).resolves.toBe("const a = {;");
});
