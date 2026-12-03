const { withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const LIBRARY_PACKAGES = ["com/facebook/react", "com/facebook/hermes", "expo/modules"];

function baselineProfileRules(applicationId) {
  const packages = [...LIBRARY_PACKAGES, applicationId.replaceAll(".", "/")];
  return `${packages.flatMap((name) => [`HSPL${name}/**->**(**)**`, `L${name}/**;`]).join("\n")}\n`;
}

module.exports = function withAndroidBaselineProfile(config) {
  return withDangerousMod(config, [
    "android",
    async (nextConfig) => {
      const applicationId = nextConfig.android?.package;
      if (!applicationId) {
        throw new Error("withAndroidBaselineProfile: android.package is required.");
      }
      const target = path.join(
        nextConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "baseline-prof.txt",
      );
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, baselineProfileRules(applicationId), "utf8");
      return nextConfig;
    },
  ]);
};
module.exports.baselineProfileRules = baselineProfileRules;
