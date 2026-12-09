import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- CoreGraphics event state exists only in the macOS SDK.
const hostPlatform = process.platform;

const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
});
// Packaging passes --output and must not ship without the helper; dev builds only lose the option.
const required = values.output !== undefined;

function isCurrent(output, sources) {
  try {
    return (
      NodeFS.statSync(output).mtimeMs >=
      Math.max(
        ...sources.map((source) => NodeFS.statSync(source).mtimeMs),
        NodeFS.statSync(NodeURL.fileURLToPath(import.meta.url)).mtimeMs,
      )
    );
  } catch {
    return false;
  }
}

function main() {
  if (hostPlatform !== "darwin") {
    if (required) throw new Error("The Mac modifier shortcut helper can only be built on macOS.");
    return;
  }
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(
    new URL("../../../native/mac-modifier-shortcut/", import.meta.url),
  );
  const sources = ["MacModifierShortcut.swift"].map((file) => NodePath.resolve(root, file));
  const output =
    values.output ?? NodePath.resolve(root, "build", values.arch, "t3-mac-modifier-shortcut");
  if (isCurrent(output, sources)) return;
  NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  const slices = targets.map((target) => `${temporary}.${target}`);
  try {
    targets.forEach((target, index) =>
      NodeChildProcess.execFileSync(
        "xcrun",
        [
          "swiftc",
          "-O",
          "-swift-version",
          "5",
          "-target",
          `${target}-apple-macos12.0`,
          ...sources,
          "-o",
          slices[index],
        ],
        { stdio: "inherit" },
      ),
    );
    NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
      stdio: "inherit",
    });
    NodeFS.renameSync(temporary, output);
  } catch (cause) {
    if (required)
      throw new Error("Building the Mac modifier shortcut helper requires Xcode.", { cause });
    console.warn(
      "Skipping the Mac modifier shortcut helper; the snapshot shortcut falls back to osascript.",
    );
  } finally {
    for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
  }
}

main();
