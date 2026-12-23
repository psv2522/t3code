# Local Nightly Android APK

`scripts/build-android-apk.py` is a standalone Python 3.12+ builder for native
macOS and Linux. It builds the Nitro app (`apps/mobile-nitro`) by default; pass
`--app mobile` for the React Native app (`apps/mobile`). Most of this page
describes the React Native path; the Nitro path is described at the end. Install git, a JDK compatible with the selected revision (17+
for the tested revision), and Android SDK command-line tools first. Set
`ANDROID_HOME` and `JAVA_HOME`, or pass `--sdk` and `--java-home`. Accept the SDK
licenses with `sdkmanager --licenses`. Allow at least 16 GiB total memory and
sufficient free disk space for dependencies and native outputs. The builder runs
one Gradle worker per CPU core with `--parallel`, a 6 GiB heap, a Gradle daemon that
exits after five idle minutes, Gradle configuration caching, and in-process Kotlin. It
does not depend on a custom memory-cap helper and does not enable WSL.

Build the current custom branch's committed source in place. With a local
`--source` and `--ref`, the builder works in that checkout, which must have
the ref checked out and no uncommitted changes. Ignored files (`node_modules`,
`.env`, `apps/mobile/android`) are reused and rewritten. Pass `--checkout` to
build in a separate persistent clone instead:

```sh
python3 scripts/build-android-apk.py \
  --source "$PWD" --ref p2code/custom \
  --sdk /opt/homebrew/share/android-commandlinetools \
  --java-home /opt/homebrew/opt/openjdk@21 \
  --confirm-arm64 'realme P3 Ultra 5G; Dimensity 8350 ARM64'
```

With no `--source` or `--ref`, it selects the latest upstream versioned nightly
tag. `--tag v…-nightly.…` selects one explicitly. It fetches that tag alone,
avoiding the moving `android-nightly` tag. `--abi` accepts React Native's
comma-separated ABI names; ARM64-only builds require `--confirm-arm64` evidence.
Neither mode incorporates uncommitted source changes. A dirty build checkout
stops the script; it never stashes or resets unrelated work.

The builder sends the validated APK to the owner's realme phone through Taildrop,
then deletes the APK after a successful transfer. If the transfer fails, it keeps
one APK at the printed path for retry. Leave `--output` unset to use
`<state-dir>/apks` (normally `~/.cache/t3-android/apks`), or pass another
directory. To retry a failed transfer:

```sh
tailscale file cp "<APK path>" prathmesh-android: && rm -f -- "<APK path>"
```

`prathmesh-android` is the default phone's Tailscale name; pass
`--taildrop-target` to select another destination. `tailscale file cp --targets`
lists current destinations. Delete the retained APK after a successful retry.
Do not copy or move build artifacts into the Mac's Downloads folder. Receipts stay
in `<state-dir>/receipts`, and v4 signing is
disabled to avoid `.idsig` sidecars.
The default persistent state is `~/.cache/t3-android`. It contains pinned
Node/pnpm downloads, a Gradle user cache, a private signing identity, and APKs.
Keep the signing directory and its protected password file backed up securely.
The script generates your key on first use and verifies the same certificate on
subsequent builds. This certificate differs from the official signing key:
you cannot update an official installation in place with it. The script never
uninstalls apps, clears phone data, or installs the APK.

Missing public Connect identifiers are copied from that revision's `.env.example`
into the build checkout's `.env`, preserving existing assignments. Existing
`.env.local` and environment overrides still apply; disabled or inconsistent
sign-in configuration fails validation. No private EAS credentials are needed.

Workspace dependencies are installed with the revision's pinned pnpm only when
the lockfile, workspace manifests, local `file:` module JS/TS sources, or Node/pnpm
versions change. The mobile typecheck runs on every build (concurrently with
read-only Expo config, fingerprint, and signing checks) and a failure stops before
Expo generation or Gradle. Android-relevant native/config changes trigger Expo
prebuild and sync only changed files into `apps/mobile/android`, preserving
unchanged file mtimes, `android/.gradle`, `android/app/.cxx`, and (unless SDK,
NDK, AGP, CMake, or ABI changed) `android/build` and `android/app/build`.
Unchanged native inputs skip prebuild.

Metro's transform cache persists under `<state-dir>/metro-tmp`, while transient
APK staging files use a temporary directory deleted on exit. A Gradle init script
sets `hermesFlags = ['-O', '-g0']` (skipping unused release sourcemaps and
sourcemap composition while keeping full Hermes `-O` bytecode), applies
`-dontoptimize` to R8 by default (keeping tree-shaking, resource shrinking,
obfuscation, and ART baseline profiles; pass `--full-r8` for full R8 optimization),
and wires `ccache` into CMake whenever `ccache` is available on `PATH`.
Gradle runs with `-x :app:lintVitalRelease`, build caching, and configuration
caching (automatically invalidated when dependencies or prebuild files change).
The build leaves a Gradle daemon running for five minutes so a rebuild starts warm.

The generated preview app uses `com.t3tools.t3code.preview`. Validation checks
its signing certificate, launchable activity, ABIs, embedded preview and Connect
configuration, 16 KiB ZIP alignment, an uncompressed Hermes bundle, compressed
native libraries, and disabled over-the-air updates.
A `.receipt.json` in `<state-dir>/receipts` records provenance, versions, checks, size, hash,
cache state, and measured duration. A successful APK build does not verify phone
installation or launch. The bundle is stored uncompressed so Android maps it in
place, which shortens the bundle load. The native libraries stay compressed:
storing them added about 40 MB to the APK without a measurable cold-start gain.
Updates are disabled with `T3CODE_MOBILE_UPDATES_ENABLED=0` so the app never
fetches upstream JavaScript.

The Nitro path installs `@t3tools/mobile-nitro...` when its manifests change, runs
`prepare:native` (needs `bun` on `PATH`) and the mobile-nitro typecheck, then builds
with the app's own Gradle project. It keeps upstream's Nitro release settings, so
there is no Expo prebuild, init script or R8 override. The app is
`com.t3tools.nitrotrial`. Validation checks the signing certificate, package,
launchable activity, ABIs, 16 KiB ZIP alignment and a non-empty `assets/main.js`.

Rerun the same command to reuse caches. Do not routinely clean or rerun every
Gradle task. Compare equivalent builds before making speed claims.
