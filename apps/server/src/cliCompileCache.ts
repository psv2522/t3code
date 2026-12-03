// oxlint-disable effecttsgo/node-builtin-import -- Runs before the CLI's Effect runtime loads.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export function enableCliCompileCache(): void {
  try {
    const cacheRoot =
      process.env.XDG_CACHE_HOME ||
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before the CLI's Effect runtime loads.
      (process.platform === "win32" ? NodeOS.tmpdir() : NodePath.join(NodeOS.homedir(), ".cache"));
    const directory = NodePath.join(cacheRoot, "t3code", "compile-cache");
    if (process.env.APPIMAGE) {
      // AppImage paths change each launch. Older shims cached anyway, filling Node's engine folders.
      for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && /^v\d/.test(entry.name)) {
          NodeFS.rmSync(NodePath.join(directory, entry.name), { recursive: true, force: true });
        }
      }
      return;
    }
    // Portable entries survive the install path changing between versions; older Nodes reject the options object.
    try {
      NodeModule.enableCompileCache({ directory, portable: true });
    } catch {
      NodeModule.enableCompileCache(directory);
    }
  } catch {}
}
