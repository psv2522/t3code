import {
  decodeCompactThirdPartyLicenseManifest,
  type ThirdPartyLicenseManifest,
} from "@t3tools/shared/thirdPartyLicenses";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { m } from "../../i18n/messages";

async function loadMobileThirdPartyLicenses(): Promise<ThirdPartyLicenseManifest> {
  const [{ Asset }, { File }] = await Promise.all([
    import("expo-asset"),
    import("expo-file-system"),
  ]);
  const asset = Asset.fromModule(
    require("@t3tools/mobile-third-party-licenses/manifest.licenses") as number,
  );
  await asset.downloadAsync();
  const text = await new File(asset.localUri ?? asset.uri).text();
  return decodeCompactThirdPartyLicenseManifest(JSON.parse(text), m);
}

export const mobileThirdPartyLicensesAtom = Atom.make(
  Effect.promise(loadMobileThirdPartyLicenses),
).pipe(Atom.keepAlive, Atom.withLabel("mobile-third-party-licenses"));
