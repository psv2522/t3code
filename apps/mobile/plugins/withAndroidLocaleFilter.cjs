const { withAppBuildGradle } = require("expo/config-plugins");
const gtConfig = require("../gt.config.json");

const ANCHOR = /^(\s*)defaultConfig \{\n/m;

const appLanguages = () => [
  ...new Set([gtConfig.defaultLocale, ...gtConfig.locales].map((locale) => locale.split("-")[0])),
];

function addLocaleFilter(contents) {
  if (contents.includes("resourceConfigurations")) return contents;
  const match = ANCHOR.exec(contents);
  if (!match) {
    throw new Error(
      "withAndroidLocaleFilter: could not find defaultConfig in app/build.gradle — the Expo template changed; update the plugin anchor.",
    );
  }
  const languages = appLanguages()
    .map((language) => `"${language}"`)
    .join(", ");
  const line = `${match[1]}    resourceConfigurations += [${languages}]\n`;
  return (
    contents.slice(0, match.index + match[0].length) +
    line +
    contents.slice(match.index + match[0].length)
  );
}

module.exports = function withAndroidLocaleFilter(config) {
  return withAppBuildGradle(config, (nextConfig) => {
    nextConfig.modResults.contents = addLocaleFilter(nextConfig.modResults.contents);
    return nextConfig;
  });
};
module.exports.addLocaleFilter = addLocaleFilter;
