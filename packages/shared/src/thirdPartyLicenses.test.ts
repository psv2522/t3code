import { describe, expect, it } from "vite-plus/test";

import {
  decodeCompactThirdPartyLicenseManifest,
  decodeThirdPartyLicenseManifest,
  type ThirdPartyLicenseEntry,
} from "./thirdPartyLicenses.js";

const ENTRIES: ReadonlyArray<ThirdPartyLicenseEntry> = [
  {
    bundles: ["web"],
    kind: "package",
    license: "MIT",
    name: "react",
    noticeText: "React license",
    sourceUrl: "https://react.dev",
    version: "19.2.6",
  },
  {
    bundles: ["assets", "mobile"],
    kind: "custom",
    license: "CC-BY-4.0",
    name: "sample-icons",
    noticeText: "Icon notice",
    sourceUrl: null,
    version: null,
  },
];

describe("third-party license manifests", () => {
  it("rejects unsafe source links", () => {
    expect(() =>
      decodeThirdPartyLicenseManifest({
        schemaVersion: 1,
        entries: [{ ...ENTRIES[0]!, sourceUrl: "javascript:alert(1)" }],
      }),
    ).toThrow("invalid shape");
  });

  it("restores shared notice text from a compact manifest", () => {
    const [react, icons] = ENTRIES;
    const { noticeText: _react, ...reactEntry } = react!;
    const { noticeText: _icons, ...iconsEntry } = icons!;
    const manifest = decodeCompactThirdPartyLicenseManifest({
      schemaVersion: 1,
      templates: ["Shared"],
      entries: [
        { ...reactEntry, noticeTemplate: 0 },
        { ...iconsEntry, noticeTemplate: 0 },
      ],
    });

    expect(manifest.entries.map((entry) => entry.noticeText)).toEqual(["Shared", "Shared"]);
  });

  it("rejects a compact manifest that points past its templates", () => {
    const { noticeText: _text, ...entry } = ENTRIES[0]!;
    expect(() =>
      decodeCompactThirdPartyLicenseManifest({
        schemaVersion: 1,
        templates: [],
        entries: [{ ...entry, noticeTemplate: 0 }],
      }),
    ).toThrow("unsupported format");
  });
});
