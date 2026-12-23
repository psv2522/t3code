// oxlint-disable effecttsgo/node-builtin-import -- compiles real source files on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { transform } from "oxc-transform-react";
import { describe, expect, it } from "vite-plus/test";

const sourceRoot = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

const sourceFiles = NodeFS.readdirSync(sourceRoot, { recursive: true })
  .map(String)
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith(".d.ts"));

// Files the compiler still skips: remove one once it compiles, and add none.
const knownBailouts = new Set([
  "features/connection/WelcomeIntro.tsx",
  "features/devices/DevicePreviewScreen.tsx",
  "features/files/FilePreviews.tsx",
  "features/files/ZipArchiveView.tsx",
  "features/keyboard/CommandPalette.tsx",
  "features/keyboard/HardwareKeyboardCommandProvider.tsx",
  "features/markdown/Markdown.tsx",
  "features/newChat/useDraftGitMenu.ts",
  "features/pull-requests/PullRequestScreen.tsx",
  "features/review/ThreadReviewScreen.tsx",
  "features/settings/NotificationsScreen.tsx",
  "features/settings/T3ConnectProfilePage.tsx",
  "features/settings/ThreadRowsScreen.tsx",
  "features/settings/VoiceScreens.tsx",
  "features/thread/AgentRequestCards.tsx",
  "features/thread/AssistantCitationSheet.tsx",
  "features/thread/embedWidth.ts",
  "features/thread/git/GitCommitScreen.tsx",
  "features/thread/useSubagentStop.ts",
  "navigation/createSheetSplitNavigator.tsx",
  "state/olderSettledShelf.ts",
  "ui/NavigationBar.tsx",
]);

const bailouts = async (file: string) => {
  const absolute = NodePath.join(sourceRoot, file);
  const result = await transform(absolute, NodeFS.readFileSync(absolute, "utf8"), {
    jsx: { runtime: "automatic", development: false, refresh: false },
    reactCompiler: { reportDiagnostics: true },
  });
  return result.errors.map((error) => error.codeframe ?? error.message);
};

// Lint reports most compiler bailouts, but not every one (try/finally, throw
// inside try). A skipped file still builds, just unmemoized, so check the output.
describe("React Compiler coverage", () => {
  it.each(sourceFiles.filter((file) => !knownBailouts.has(file)))("compiles %s", async (file) => {
    expect(await bailouts(file)).toEqual([]);
  });
  it.each([...knownBailouts])("still skips %s", async (file) => {
    expect(await bailouts(file)).not.toEqual([]);
  });
});
