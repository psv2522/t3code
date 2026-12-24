// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";

import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AntigravityAuthMethod } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import * as Digest from "effect/crypto/Digest";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpErrors from "effect-acp/errors";
import type { McpServer } from "effect-acp/compat";
import { CODE_MODE_INSTRUCTIONS } from "./CodeMode.ts";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  antigravityUserSkillDirectories,
  resolveAntigravityUserHome,
} from "./Drivers/AntigravitySkills.ts";

export const ANTIGRAVITY_AUTH_STDOUT_PREFIX =
  "Open the following link to authenticate the ACP server: ";
export const ANTIGRAVITY_AUTH_BROWSER_MARKER = "__T3_ANTIGRAVITY_AUTH_URL__";
export const ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE =
  "Sign in to Antigravity in Settings before you continue.";

const maxAuthorizationUrlLength = 16_384;
const maxBrowserHelperLineLength =
  Math.max(ANTIGRAVITY_AUTH_BROWSER_MARKER.length, ANTIGRAVITY_AUTH_STDOUT_PREFIX.length) +
  maxAuthorizationUrlLength +
  2;
const maxStdoutLineBytes = 16 * 1024 * 1024;
const authPrefixBytes = new TextEncoder().encode(ANTIGRAVITY_AUTH_STDOUT_PREFIX);
const decodeUrl = Schema.decodeUnknownEffect(Schema.URLFromString);
const decodeBrowserHelperUrl = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.String));
const ProfileSettingsFile = Schema.Struct({
  auth: Schema.Struct({ type: Schema.String }),
  gcp: Schema.optional(
    Schema.Struct({
      project: Schema.optional(Schema.String),
      location: Schema.optional(Schema.String),
    }),
  ),
});
const Orchestrator = Schema.Struct({
  planner: Schema.Trimmed.check(Schema.isNonEmpty()),
  executor: Schema.Trimmed.check(Schema.isNonEmpty()),
});
export type AntigravityOrchestrator = typeof Orchestrator.Type;
const OrchestratorSettings = Schema.fromJsonString(Schema.Struct({ orchestrator: Orchestrator }));
const decodeUserSettings = Schema.decodeUnknownOption(OrchestratorSettings);
const encodeOrchestratorSettings = Schema.encodeSync(OrchestratorSettings);

export function readAntigravityOrchestrator(fs: FileSystem.FileSystem, settingsPath: string) {
  return fs.readFileString(settingsPath).pipe(
    Effect.map((text) => Option.getOrUndefined(decodeUserSettings(text))?.orchestrator),
    Effect.orElseSucceed(() => undefined),
  );
}
const encodeProfileSettings = Schema.encodeSync(Schema.fromJsonString(ProfileSettingsFile));
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isAcpTransportError = Schema.is(AcpErrors.AcpTransportError);

// Python splits BROWSER on path separators before parsing quotes. Exit 0 on EPIPE to prevent browser fallback after cancellation.
const browserHelperSource =
  `process.stderr.on("error",()=>process.exit(0)).write(` +
  `"${ANTIGRAVITY_AUTH_BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",` +
  `()=>process.exit(0))`;
const browserPreflightUrl = "https://example.invalid/t3-antigravity-browser-preflight";

const removedEnvironmentKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "ANTIGRAVITY_SERVER_CSRF_TOKEN",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

export interface AntigravityProfile {
  readonly platform: NodeJS.Platform;
  readonly geminiHome: string;
  readonly acpDirectory: string;
  readonly tokenPath: string;
  readonly browserCommand: string;
  readonly caBundlePath?: string;
  readonly codeModeAgentReady?: boolean;
}

export interface AntigravityAuthConfig {
  readonly authMethod: AntigravityAuthMethod;
  readonly apiKey: string;
  readonly gcpProject: string;
  readonly gcpLocation: string;
  readonly googleApplicationCredentials?: string | undefined;
}

const ANTIGRAVITY_PERSONAL_AUTH: AntigravityAuthConfig = {
  authMethod: "oauth-personal",
  apiKey: "",
  gcpProject: "",
  gcpLocation: "",
};

export function antigravityAuthUsesBrowser(authMethod: AntigravityAuthMethod): boolean {
  return authMethod === "oauth-personal" || authMethod === "oauth-business";
}

export function antigravityAuthLabel(authMethod: AntigravityAuthMethod): string {
  switch (authMethod) {
    case "oauth-personal":
      return "Google account";
    case "oauth-business":
      return "Gemini Enterprise";
    case "gemini-api-key":
      return "Gemini API key";
    case "agent-platform":
      return "Agent Platform";
  }
}

export function antigravityAuthConfigIssue(auth: AntigravityAuthConfig): string | null {
  switch (auth.authMethod) {
    case "oauth-personal":
      return null;
    case "oauth-business":
      return auth.gcpProject && auth.gcpLocation
        ? null
        : "Gemini Enterprise needs a Google Cloud project and region in the Antigravity provider settings.";
    case "gemini-api-key":
      return auth.apiKey ? null : "Enter a Gemini API key in the Antigravity provider settings.";
    case "agent-platform":
      return auth.apiKey || (auth.gcpProject && auth.gcpLocation)
        ? null
        : "Agent Platform needs an API key, or a Google Cloud project and region, in the Antigravity provider settings.";
  }
}

/**
 * `auth.type` names the selected method so a native logout clears only that method's credentials
 * instead of every stored token. Never holds a credential.
 */
function antigravityProfileSettings(auth: AntigravityAuthConfig): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${encodeProfileSettings({
    auth: { type: auth.authMethod },
    ...(Object.keys(gcp).length > 0 ? { gcp } : {}),
  })}\n`;
}

export interface AntigravityAuthorizationUrl {
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

function authSupportError(detail: string, cause?: unknown) {
  return new AcpErrors.AcpTransportError({ detail, cause });
}

const AntigravityHelperResourceCode = Schema.Literals(["EAGAIN", "EMFILE", "ENFILE", "ENOMEM"]);
const isHelperResourceFailure = Schema.is(Schema.Struct({ code: AntigravityHelperResourceCode }));

export const ANTIGRAVITY_HELPER_RESOURCE_MESSAGE =
  "Antigravity's helper process could not start because system resources are temporarily unavailable. Try again shortly.";

/** The OS had no process, file or memory capacity to launch the browser helper. */
export class AntigravityHelperResourceError extends Schema.TaggedError<AntigravityHelperResourceError>()(
  "AntigravityHelperResourceError",
  { code: AntigravityHelperResourceCode, cause: Schema.Defect() },
) {
  override get message(): string {
    return ANTIGRAVITY_HELPER_RESOURCE_MESSAGE;
  }
}

// The 1.5 CLI answers `authenticate` with this internal error when it has no sign-in and no display.
const NATIVE_CLI_NO_BROWSER_PREFIX = "No browser is available here";

export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return (
    (isAcpRequestError(error) &&
      (error.code === -32000 ||
        (error.code === -32603 && error.errorMessage.startsWith(NATIVE_CLI_NO_BROWSER_PREFIX)))) ||
    (isAcpTransportError(error) && error.detail === ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)
  );
}

export interface AntigravityInstanceDirectories {
  readonly profile: string;
  /** Per-process temp folders from earlier releases; the driver only sweeps leftovers here. */
  readonly runtimeTemp: string;
  /** Shell shims of running shared processes. */
  readonly shells: string;
}

/** Hashes the instance ID so case-only differences stay separate on case-insensitive filesystems. */
export const resolveAntigravityInstanceDirectories = Effect.fn(
  "resolveAntigravityInstanceDirectories",
)(function* (stateDir: string, instanceId: ProviderInstanceId) {
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const key = Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(instanceId)));
  return {
    profile: path.join(stateDir, "providers", "antigravity", key),
    runtimeTemp: path.join(stateDir, "antigravity-tmp", key.slice(0, 12)),
    shells: path.join(stateDir, "antigravity-shells"),
  } satisfies AntigravityInstanceDirectories;
});

function quoteBrowserArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function antigravityEnvironment(
  profile: AntigravityProfile,
  baseEnv: NodeJS.ProcessEnv,
  auth: AntigravityAuthConfig,
) {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    // Windows treats environment keys as case-insensitive. Remove aliases too.
    if (!removedEnvironmentKeys.has(key.toUpperCase())) environment[key] = value;
  }
  // Put the GCP pair in settings.json because GOOGLE_API_KEY takes precedence in the environment.
  const credential =
    auth.authMethod === "gemini-api-key" && auth.apiKey
      ? { GEMINI_API_KEY: auth.apiKey }
      : auth.authMethod === "agent-platform" && auth.apiKey
        ? { GOOGLE_API_KEY: auth.apiKey }
        : auth.authMethod === "agent-platform" && auth.googleApplicationCredentials
          ? { GOOGLE_APPLICATION_CREDENTIALS: auth.googleApplicationCredentials }
          : {};
  return {
    ...environment,
    ...credential,
    ...(profile.caBundlePath !== undefined &&
    baseEnv.SSL_CERT_FILE === undefined &&
    baseEnv.SSL_CERT_DIR === undefined
      ? { SSL_CERT_FILE: profile.caBundlePath }
      : {}),
    // The 1.5 CLI ignores AGY_ACP_FORCE_FILE_STORAGE and keeps Google sign-ins in one OS keyring
    // entry for every profile; 1.5.30+ also refuses `--login` while a terminal session is active.
    // Forced file storage keeps sign-in, chat and logout in the profile; older 1.5 needs SSH_CONNECTION.
    ...(auth.authMethod === "oauth-personal"
      ? {
          SSH_CONNECTION: baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
          AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        }
      : {}),
    GEMINI_HOME: profile.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    // agy's troubleshooting docs specify "true"; the interactive CLI keeps self-updating with "1".
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    BROWSER: profile.browserCommand,
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
  };
}

/**
 * Separates what belongs to one thread, which a process that serves several must not carry. That is
 * every T3 Code variable the thread adds: one left in would also keep each thread from sharing.
 */
export const splitSessionEnvironment = (
  environment: NodeJS.ProcessEnv,
  instanceEnvironment: NodeJS.ProcessEnv,
) => {
  const session: Record<string, string> = {};
  const process: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(environment)) {
    if (/^T3(?:CODE)?_/.test(name) && value !== instanceEnvironment[name]) {
      if (value !== undefined) session[name] = value;
    } else process[name] = value;
  }
  return { session, process };
};

/** Bundled Python may look for certificates at paths absent on this Linux distribution. */
export const resolveAntigravityCaBundle = Effect.fn("resolveAntigravityCaBundle")(function* (
  platform: NodeJS.Platform,
  baseEnv: NodeJS.ProcessEnv,
) {
  if (platform !== "linux") return undefined;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Relative paths would resolve differently when the agent runs in the project directory.
  for (const candidate of [
    baseEnv.NIX_SSL_CERT_FILE,
    "/etc/ssl/certs/ca-bundle.crt",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/cert.pem",
  ]) {
    if (
      candidate &&
      path.isAbsolute(candidate) &&
      (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return candidate;
    }
  }
  return undefined;
});

/**
 * A mise shim finds its config and installs under HOME, so a moved HOME makes it exit with
 * "not a valid shim" before agy runs. Keep them at the user's real home; Windows mise uses LOCALAPPDATA.
 */
function miseDirectories(platform: NodeJS.Platform, baseEnv: NodeJS.ProcessEnv) {
  const realHome = baseEnv.HOME;
  if (platform === "win32" || !realHome) return {};
  return {
    MISE_CONFIG_DIR:
      baseEnv.MISE_CONFIG_DIR || `${baseEnv.XDG_CONFIG_HOME || `${realHome}/.config`}/mise`,
    MISE_DATA_DIR:
      baseEnv.MISE_DATA_DIR || `${baseEnv.XDG_DATA_HOME || `${realHome}/.local/share`}/mise`,
  };
}

/**
 * `agy usage` ignores GEMINI_HOME and reads its sign-in under `$HOME/.gemini`, so `home` points it
 * at a private copy of the instance's token with file token storage forced.
 */
export function antigravityUsageEnvironment(
  platform: NodeJS.Platform,
  baseEnv: NodeJS.ProcessEnv,
  home: string,
  caBundlePath: string | undefined,
) {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!removedEnvironmentKeys.has(key.toUpperCase())) environment[key] = value;
  }
  return {
    ...environment,
    ...(caBundlePath !== undefined &&
    baseEnv.SSL_CERT_FILE === undefined &&
    baseEnv.SSL_CERT_DIR === undefined
      ? { SSL_CERT_FILE: caBundlePath }
      : {}),
    ...miseDirectories(platform, baseEnv),
    HOME: home,
    USERPROFILE: home,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    // Keep the older storage hint for runtimes that predate AGY_CLI_FORCE_FILE_TOKEN_STORAGE.
    SSH_CONNECTION: baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
}

class AntigravitySkillLinkError extends Schema.TaggedError<AntigravitySkillLinkError>()(
  "AntigravitySkillLinkError",
  { link: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not link Antigravity user configuration at ${this.link}.`;
  }
}

class AntigravityPluginSyncError extends Schema.TaggedError<AntigravityPluginSyncError>()(
  "AntigravityPluginSyncError",
  { destination: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not copy the Antigravity plugin to ${this.destination}.`;
  }
}

const antigravityUserConfigFiles = [
  ["AGENTS.md"],
  ["GEMINI.md"],
  ["config", "AGENTS.md"],
  ["config", "GEMINI.md"],
  ["config", "mcp_config.json"],
] as const;

const RuleCopiesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeRuleCopies = Schema.decodeUnknownOption(RuleCopiesJson);
const encodeRuleCopies = Schema.encodeSync(RuleCopiesJson);

const isSymlink = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.readLink(filePath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const ProfileSkillsConfigPath = Schema.Struct({ path: Schema.String });
const ProfileSkillsConfigJson = Schema.fromJsonString(
  Schema.Struct({
    inherits: Schema.optional(Schema.Array(ProfileSkillsConfigPath)),
    entries: Schema.optional(Schema.Array(ProfileSkillsConfigPath)),
  }),
);
const decodeProfileSkillsConfig = Schema.decodeUnknownOption(ProfileSkillsConfigJson);
const encodeProfileSkillsConfig = Schema.encodeSync(ProfileSkillsConfigJson);

/**
 * agy counts each skill's configured path against its skill-list budget, so linking ~/.gemini's
 * skill folders under the long profile path evicts skills. agy also denies reads through links
 * that leave --gemini-dir. Referencing the global paths in skills.json avoids both problems.
 */
const syncAntigravityUserSkillsConfig = Effect.fn("syncAntigravityUserSkillsConfig")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
  }): Effect.fn.Return<
    "synced" | "profile-owned" | "failed",
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userGemini = path.join(input.userHome, ".gemini");
    const userSkillDirectories = antigravityUserSkillDirectories(path, userGemini);
    const userSkillsJson = path.join(userGemini, "config", "skills.json");
    const profileSkillsJson = path.join(input.profileDirectory, "config", "skills.json");
    const isType = (target: string, type: FileSystem.File.Type) =>
      fs.stat(target).pipe(
        Effect.map((info) => info.type === type),
        Effect.orElseSucceed(() => false),
      );

    return yield* Effect.gen(function* () {
      if (yield* isSymlink(fs, path.dirname(profileSkillsJson))) return "profile-owned" as const;
      const entries: Array<{ readonly path: string }> = [];
      for (const directory of userSkillDirectories) {
        if (yield* isType(directory, "Directory")) entries.push({ path: directory });
      }
      const inherits = (yield* isType(userSkillsJson, "File")) ? [{ path: userSkillsJson }] : [];
      const desired =
        entries.length === 0 && inherits.length === 0
          ? undefined
          : `${encodeProfileSkillsConfig({
              ...(inherits.length > 0 ? { inherits } : {}),
              ...(entries.length > 0 ? { entries } : {}),
            })}\n`;

      // Earlier versions linked (POSIX) or copied (Windows) ~/.gemini/config/skills.json here.
      const linkTarget = yield* fs.readLink(profileSkillsJson).pipe(
        Effect.map((target): string | undefined => target),
        Effect.orElseSucceed(() => undefined),
      );
      const isLegacyLink =
        linkTarget !== undefined &&
        path.resolve(path.dirname(profileSkillsJson), linkTarget) === path.resolve(userSkillsJson);
      if (linkTarget !== undefined && !isLegacyLink) return "profile-owned" as const;
      const current = isLegacyLink
        ? undefined
        : yield* fs.readFileString(profileSkillsJson).pipe(
            Effect.map((text): string | undefined => text),
            Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
          );
      if (current !== undefined && current !== "" && current !== desired) {
        const legacyCopy = yield* fs
          .readFileString(path.join(input.profileDirectory, ".t3-rule-copies.json"))
          .pipe(
            Effect.map(
              (text) => Option.getOrUndefined(decodeRuleCopies(text))?.["config/skills.json"],
            ),
            Effect.orElseSucceed(() => undefined),
          );
        const references = Option.getOrUndefined(decodeProfileSkillsConfig(current));
        const hasInherits =
          references?.inherits !== undefined &&
          references.inherits.length === 1 &&
          references.inherits[0]?.path === userSkillsJson;
        const entryPaths = references?.entries?.map((entry) => entry.path);
        // Entries must be our global roots in our order, with no extras or duplicates.
        const hasEntries =
          entryPaths !== undefined &&
          entryPaths.length > 0 &&
          entryPaths.join("\0") ===
            userSkillDirectories.filter((directory) => entryPaths.includes(directory)).join("\0");
        // Decoding drops unknown keys such as include_only, so only an exact re-encode is ours.
        const isGenerated =
          references !== undefined &&
          `${encodeProfileSkillsConfig(references)}\n` === current &&
          (references.inherits === undefined || hasInherits) &&
          (references.entries === undefined || hasEntries) &&
          (hasInherits || hasEntries);
        if (!isGenerated && current !== legacyCopy) return "profile-owned" as const;
      }

      if (desired === undefined) {
        if (isLegacyLink || current !== undefined) {
          yield* fs
            .remove(profileSkillsJson)
            .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
        }
      } else if (isLegacyLink) {
        // writeFileStringAtomically follows symlinks; rename directly to replace the link atomically.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const tempPath = yield* fs.makeTempFileScoped({
              directory: path.dirname(profileSkillsJson),
              prefix: "t3-skills-",
            });
            yield* fs.writeFileString(tempPath, desired);
            yield* fs.rename(tempPath, profileSkillsJson);
          }),
        );
      } else if (current !== desired) {
        yield* writeFileStringAtomically({ filePath: profileSkillsJson, contents: desired });
      }
      return "synced" as const;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user skills are not referenced from the profile.", {
          profileSkillsJson,
          error,
        }).pipe(Effect.as("failed" as const)),
      ),
    );
  },
);

/** Private GEMINI_HOME isolates credentials and hooks; link global rules, MCP servers and, as a fallback, skills from the real ~/.gemini. */
const linkAntigravityUserConfig = Effect.fn("linkAntigravityUserConfig")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
  readonly linkSkillDirectories: boolean;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const userGemini = path.join(input.userHome, ".gemini");
  const links = antigravityUserSkillDirectories(path, input.profileDirectory);
  const targets = antigravityUserSkillDirectories(path, userGemini);
  const directoryType = input.platform === "win32" ? "junction" : "dir";
  for (const [link, target, type] of [
    [links[0], targets[0], directoryType],
    [links[1], targets[1], directoryType],
    [
      path.join(input.profileDirectory, "config", "rules"),
      path.join(userGemini, "config", "rules"),
      directoryType,
    ],
    // File symlinks need elevation or Developer Mode on Windows, so config files are copied there.
    ...(input.platform === "win32"
      ? []
      : antigravityUserConfigFiles.map(
          (segments) =>
            [
              path.join(input.profileDirectory, ...segments),
              path.join(userGemini, ...segments),
              "file",
            ] as const,
        )),
  ] as const) {
    yield* Effect.gen(function* () {
      const parentDir = path.dirname(link);
      if (parentDir !== input.profileDirectory && (yield* isSymlink(fs, parentDir))) return;
      const retireSkillLink =
        !input.linkSkillDirectories && (link === links[0] || link === links[1]);
      if (retireSkillLink || !(yield* fs.exists(target))) {
        // We create absolute links. Normalizing a custom link can collapse ".." across a symlink.
        const previous = yield* fs.readLink(link).pipe(Effect.option);
        if (Option.isSome(previous) && previous.value === target) yield* fs.remove(link);
        return;
      }
      const existing = yield* fs.readLink(link).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        // An empty folder or file is the harness's placeholder from a launch without the link
        // (the CLI writes a 0-byte mcp_config.json). rmdir refuses a non-empty folder.
        Effect.catch((error) =>
          Effect.tryPromise({
            try: async () => {
              const info = await NodeFSP.lstat(link);
              if (info.isFile() && info.size === 0) return NodeFSP.unlink(link);
              return NodeFSP.rmdir(link);
            },
            catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
          }).pipe(
            Effect.as(undefined),
            Effect.mapError(() => error),
          ),
        ),
      );
      if (existing !== undefined) return;
      yield* fs.makeDirectory(parentDir, { recursive: true });
      yield* Effect.tryPromise({
        try: () => NodeFSP.symlink(target, link, type),
        catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user configuration is not linked into the profile.", {
          link,
          target,
          error,
        }),
      ),
    );
  }
});

/** Copies refresh each launch; the recorded copy keeps edited files untouched, and clears the retired skills.json record once handled. */
const copyAntigravityUserConfigFiles = Effect.fn("copyAntigravityUserConfigFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
    readonly clearLegacySkillsCopy: boolean;
  }): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifestPath = path.join(input.profileDirectory, ".t3-rule-copies.json");
    const readOptional = (file: string) =>
      fs.readFileString(file).pipe(Effect.orElseSucceed((): string | undefined => undefined));
    const manifestText = yield* readOptional(manifestPath);
    const copies: Record<string, string> = {
      ...Option.getOrElse(decodeRuleCopies(manifestText), () => ({})),
    };
    if (input.clearLegacySkillsCopy) delete copies["config/skills.json"];
    for (const segments of antigravityUserConfigFiles) {
      const key = segments.join("/");
      const link = path.join(input.profileDirectory, ...segments);
      const target = path.join(input.userHome, ".gemini", ...segments);
      yield* Effect.gen(function* () {
        const parentDir = path.dirname(link);
        if (
          (parentDir !== input.profileDirectory && (yield* isSymlink(fs, parentDir))) ||
          (yield* isSymlink(fs, link))
        ) {
          delete copies[key];
          return;
        }
        const current = yield* readOptional(link);
        if (current !== undefined && current !== "" && current !== copies[key]) {
          delete copies[key];
          return;
        }
        const source = yield* readOptional(target);
        if (source === undefined) {
          if (current !== undefined) yield* fs.remove(link);
          delete copies[key];
          return;
        }
        yield* fs.makeDirectory(parentDir, { recursive: true });
        yield* fs.writeFileString(link, source);
        copies[key] = source;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Antigravity user configuration is not copied into the profile.", {
            link,
            target,
            error,
          }),
        ),
      );
    }
    yield* fs
      .writeFileString(manifestPath, encodeRuleCopies(copies))
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Antigravity rule copy record could not be written.", { error }),
        ),
      );
  },
);

// Sync in place so plugin directory inodes stay intact for running agy MCP servers.
async function syncDirectoryInPlace(
  sourceDir: string,
  destinationDir: string,
  path: Path.Path,
  preserveNames?: ReadonlySet<string>,
  overrides?: ReadonlyMap<string, string>,
): Promise<void> {
  const destinationStat = await NodeFSP.lstat(destinationDir).catch(() => undefined);
  if (destinationStat !== undefined && !destinationStat.isDirectory()) {
    await NodeFSP.rm(destinationDir, { recursive: true, force: true });
  }
  await NodeFSP.mkdir(destinationDir, { recursive: true });

  const sourceEntries = await NodeFSP.readdir(sourceDir);
  const sourceNames = new Set(sourceEntries);
  const destinationEntries = await NodeFSP.readdir(destinationDir);

  for (const name of destinationEntries) {
    if (sourceNames.has(name) || preserveNames?.has(name)) continue;
    await NodeFSP.rm(path.join(destinationDir, name), { recursive: true, force: true });
  }

  for (const name of sourceEntries) {
    const sourceEntry = path.join(sourceDir, name);
    const destinationEntry = path.join(destinationDir, name);
    const override = overrides?.get(name);
    if (override !== undefined) {
      const existing = await NodeFSP.readFile(destinationEntry, "utf8").catch(() => undefined);
      if (existing !== override) await NodeFSP.writeFile(destinationEntry, override);
      continue;
    }
    const sourceStat = await NodeFSP.stat(sourceEntry);
    if (sourceStat.isDirectory()) {
      await syncDirectoryInPlace(sourceEntry, destinationEntry, path, preserveNames);
      continue;
    }
    const existingStat = await NodeFSP.lstat(destinationEntry).catch(() => undefined);
    if (
      existingStat?.isFile() &&
      existingStat.size === sourceStat.size &&
      (existingStat.mode & 0o777) === (sourceStat.mode & 0o777)
    ) {
      const [sourceBytes, destinationBytes] = await Promise.all([
        NodeFSP.readFile(sourceEntry),
        NodeFSP.readFile(destinationEntry),
      ]);
      if (sourceBytes.equals(destinationBytes)) continue;
    }
    if (existingStat !== undefined && !existingStat.isFile()) {
      await NodeFSP.rm(destinationEntry, { recursive: true, force: true });
    }
    await NodeFSP.cp(sourceEntry, destinationEntry, { dereference: true, force: true });
  }
}

type JsonObject = { [key: string]: unknown };
const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const decodeJsonObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isNodeCommand = (command: string) =>
  /^node(?:\.exe)?$/i.test(command.split(/[\\/]/).at(-1) ?? "");
const quoteShellWord = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/**
 * Plugin MCP servers and hooks often pin a version-manager node path that later disappears.
 * Repoint a missing node at T3's runtime, and report commands that still cannot launch:
 * the codemode agent strips native file tools, so a dead `cm` server leaves it with none.
 */
const repairCodeModeLaunchCommands = Effect.fn("repairCodeModeLaunchCommands")(function* (input: {
  readonly pluginDirectory: string;
  readonly runtimeExecutablePath: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const broken: Array<string> = [];
  const overrides = new Map<string, string>();

  const resolveLauncher = Effect.fn(function* (command: string) {
    const target =
      !path.isAbsolute(command) && /[\\/]/.test(command)
        ? path.join(input.pluginDirectory, command)
        : command;
    if ((yield* resolveCommandPath(target, { env: input.environment })) !== null) return command;
    return isNodeCommand(command) ? input.runtimeExecutablePath : undefined;
  });
  const readJson = Effect.fn(function* (name: string) {
    const file = path.join(input.pluginDirectory, name);
    if (!(yield* fs.exists(file))) return undefined;
    const decoded = decodeJsonObject(yield* fs.readFileString(file));
    if (Option.isNone(decoded) || !isJsonObject(decoded.value)) {
      broken.push(`${name} is not a JSON object`);
      return undefined;
    }
    return decoded.value;
  });

  const mcpConfig = yield* readJson("mcp_config.json");
  let mcpChanged = false;
  const servers = mcpConfig?.mcpServers;
  for (const [name, server] of Object.entries(isJsonObject(servers) ? servers : {})) {
    if (!isJsonObject(server) || typeof server.command !== "string") continue;
    const launcher = yield* resolveLauncher(server.command);
    if (launcher === undefined) {
      broken.push(`MCP server ${name}: ${server.command}`);
      continue;
    }
    const script = Array.isArray(server.args) ? server.args[0] : undefined;
    if (
      isNodeCommand(launcher) &&
      typeof script === "string" &&
      path.isAbsolute(script) &&
      !(yield* fs.exists(script))
    ) {
      broken.push(`MCP server ${name}: ${script}`);
    }
    if (launcher !== server.command) {
      server.command = launcher;
      mcpChanged = true;
    }
  }
  if (mcpConfig !== undefined && mcpChanged) {
    overrides.set("mcp_config.json", yield* encodeJson(mcpConfig));
  }

  const hooksConfig = yield* readJson("hooks.json");
  let hooksChanged = false;
  const hookCommands: Array<JsonObject> = [];
  const collectHookCommands = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(collectHookCommands);
    if (!isJsonObject(value)) return;
    if (value.type === "command" && typeof value.command === "string") hookCommands.push(value);
    Object.values(value).forEach(collectHookCommands);
  };
  collectHookCommands(hooksConfig);
  for (const hook of hookCommands) {
    const command = String(hook.command);
    const executable = /^\S+/.exec(command)?.[0];
    if (executable === undefined || /^["']/.test(executable)) continue;
    const launcher = yield* resolveLauncher(executable);
    if (launcher === undefined) {
      broken.push(`hook: ${executable}`);
      continue;
    }
    if (launcher !== executable) {
      hook.command = `${quoteShellWord(launcher)}${command.slice(executable.length)}`;
      hooksChanged = true;
    }
  }
  if (hooksConfig !== undefined && hooksChanged) {
    overrides.set("hooks.json", yield* encodeJson(hooksConfig));
  }

  return { broken, overrides };
});

export const ANTIGRAVITY_CODE_MODE_SOLO_AGENT = "codemode-focused";

export const sessionToolProfile = Effect.fn("Antigravity.sessionToolProfile")(function* (
  profile: AntigravityProfile,
  server: Extract<McpServer, { readonly command: string }> | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag-tools-" });
  const config = path.join(home, "config");
  const plugins = path.join(config, "plugins");
  yield* fs.makeDirectory(plugins, { recursive: true });
  for (const [folder, skip] of [
    ["", "config"],
    ["config", "plugins"],
    ["config/plugins", "codemode"],
  ] as const) {
    const source = path.join(profile.geminiHome, folder);
    if (!(yield* fs.exists(source))) continue;
    for (const name of yield* fs.readDirectory(source)) {
      if (name === skip) continue;
      const from = path.join(source, name);
      const to = path.join(home, folder, name);
      if (folder === "config/plugins") yield* fs.copy(from, to);
      else yield* fs.symlink(from, to);
    }
  }
  if (server) {
    const plugin = path.join(plugins, "codemode");
    const agent = path.join(plugin, "agents", "codemode");
    yield* fs.makeDirectory(agent, { recursive: true });
    yield* fs.writeFileString(path.join(plugin, "plugin.json"), '{"name":"codemode"}');
    const cm = {
      command: server.command,
      args: server.args ?? [],
      env: Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value])),
      tools: { codemode_read: { eager: true }, codemode_exec: { eager: true } },
      timeoutSeconds: 180,
    };
    yield* fs.writeFileString(
      path.join(plugin, "mcp_config.json"),
      yield* encodeJson({ mcpServers: { cm } }),
      { mode: 0o600 },
    );
    const instructions = `---
name: codemode
description: Code Mode
mainAgent: true
subagent: true
tools:
  - search_web
  - ask_question
  - update_steps
  - invoke_subagent
  - schedule
---

${CODE_MODE_INSTRUCTIONS}
`;
    yield* fs.writeFileString(path.join(agent, "agent.md"), instructions);
    const solo = path.join(plugin, "agents", ANTIGRAVITY_CODE_MODE_SOLO_AGENT);
    yield* fs.makeDirectory(solo);
    yield* fs.writeFileString(
      path.join(solo, "agent.md"),
      antigravityCodeModeSoloAgent(instructions),
    );
  }
  return { ...profile, geminiHome: home, codeModeAgentReady: server !== undefined };
});

const SOLO_DELEGATION_RULE = `

## Delegation

Do the work yourself. Most requests need no subagent, including multi-step edits, builds, installs, file transfers, and verification. Call \`invoke_subagent\` only when the user asks for one, or when two or more large, independent investigations would clearly finish faster in parallel. Never delegate a single task, the next step of your own plan, or anything you can finish in a few tool calls.
`;

/** The codemode agent for sessions that are not Orchestrator: subagents stay available but rare. */
export const antigravityCodeModeSoloAgent = (agent: string) =>
  `${agent
    .replace(/^name:[ \t]*codemode[ \t]*$/m, `name: ${ANTIGRAVITY_CODE_MODE_SOLO_AGENT}`)
    .replace(/^subagent:[ \t]*true[ \t]*$/m, "subagent: false")
    .trimEnd()}${SOLO_DELEGATION_RULE}`;

/** Antigravity skips symlinked plugin directories, so copy the global codemode plugin when enabled. */
const syncAntigravityCodeModePlugin = Effect.fn("syncAntigravityCodeModePlugin")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
  readonly enabled: boolean;
  readonly runtimeExecutablePath: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(input.userHome, ".gemini", "config", "plugins", "codemode");
  const destination = path.join(input.profileDirectory, "config", "plugins", "codemode");
  const markerName = ".t3-synced-codemode";
  const marker = path.join(destination, markerName);
  const removeSynced = Effect.gen(function* () {
    if (yield* fs.exists(marker)) {
      yield* fs.remove(destination, { recursive: true, force: true });
    }
  });

  if (!input.enabled) {
    yield* removeSynced.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not remove synced Antigravity Code Mode plugin.", {
          destination,
          error,
        }),
      ),
    );
    return false;
  }

  return yield* Effect.gen(function* () {
    if (!(yield* fs.exists(path.join(source, "plugin.json")))) {
      yield* removeSynced;
      return false;
    }
    const { broken, overrides } = yield* repairCodeModeLaunchCommands({
      pluginDirectory: source,
      runtimeExecutablePath: input.runtimeExecutablePath,
      environment: input.environment,
    });
    if (broken.length > 0) {
      yield* Effect.logWarning(
        "Antigravity Code Mode plugin cannot launch; using native tools instead.",
        { source, broken },
      );
      yield* removeSynced;
      return false;
    }
    yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    yield* Effect.tryPromise({
      try: () =>
        syncDirectoryInPlace(
          source,
          destination,
          path,
          new Set([markerName, ANTIGRAVITY_CODE_MODE_SOLO_AGENT]),
          overrides,
        ),
      catch: (cause) => new AntigravityPluginSyncError({ destination, cause }),
    });
    if (!(yield* fs.exists(marker))) {
      yield* fs.writeFileString(marker, "1\n");
    }
    const agentFile = path.join(destination, "agents", "codemode", "agent.md");
    if (!(yield* fs.exists(agentFile))) return false;
    const soloFile = path.join(destination, "agents", ANTIGRAVITY_CODE_MODE_SOLO_AGENT, "agent.md");
    const solo = antigravityCodeModeSoloAgent(yield* fs.readFileString(agentFile));
    if ((yield* fs.readFileString(soloFile).pipe(Effect.orElseSucceed(() => ""))) !== solo) {
      yield* fs.makeDirectory(path.dirname(soloFile), { recursive: true });
      yield* fs.writeFileString(soloFile, solo);
    }
    return true;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not sync Antigravity Code Mode plugin into profile.", {
        source,
        destination,
        error,
      }).pipe(Effect.andThen(removeSynced.pipe(Effect.ignore)), Effect.as(false)),
    ),
  );
});

export const prepareAntigravityProfile = Effect.fn("prepareAntigravityProfile")(function* (input: {
  readonly profileDirectory: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly runtimeExecutablePath?: string;
  readonly platform?: NodeJS.Platform;
  readonly auth?: AntigravityAuthConfig;
  readonly userHome?: string;
  readonly codeMode?: boolean;
}) {
  const auth = input.auth ?? ANTIGRAVITY_PERSONAL_AUTH;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = input.platform ?? (yield* HostProcess.Platform);
  const userHome =
    input.userHome ??
    resolveAntigravityUserHome(
      platform,
      input.baseEnv ?? process.env,
      yield* HostProcess.HomeDirectory,
    );
  const runtimeExecutablePath =
    input.runtimeExecutablePath ??
    (yield* resolveNodeExecutable("Antigravity sign-in", input.baseEnv).pipe(
      Effect.mapError(
        (cause) =>
          new AcpErrors.AcpTransportError({
            detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
            cause,
          }),
      ),
    ));
  const helperExecutable =
    platform === "win32" ? runtimeExecutablePath.replaceAll("\\", "/") : runtimeExecutablePath;
  const browserArguments = [helperExecutable, "-e", browserHelperSource, "--", "%s"];
  const browserCommand = browserArguments.map(quoteBrowserArgument).join(" ");
  if (
    browserCommand.includes(platform === "win32" ? ";" : ":") ||
    helperExecutable.includes("\r") ||
    helperExecutable.includes("\n") ||
    helperExecutable.includes("\0") ||
    helperExecutable.includes("%s")
  ) {
    return yield* authSupportError(
      "The T3 runtime path cannot be used to suppress Antigravity browser launches.",
    );
  }

  const geminiHome = path.resolve(input.profileDirectory);
  const acpDirectory = path.join(geminiHome, "antigravity-acp");
  const caBundlePath = yield* resolveAntigravityCaBundle(platform, input.baseEnv ?? process.env);
  const profile: AntigravityProfile = {
    platform,
    geminiHome,
    acpDirectory,
    tokenPath: path.join(acpDirectory, "acp_token.json"),
    browserCommand,
    ...(caBundlePath === undefined ? {} : { caBundlePath }),
  };
  const environment = antigravityEnvironment(profile, input.baseEnv ?? process.env, auth);
  yield* Effect.gen(function* () {
    const child = yield* spawner
      .spawn(
        ChildProcess.make(
          helperExecutable,
          ["-e", browserHelperSource, "--", browserPreflightUrl],
          { env: environment, extendEnv: false, shell: false },
        ),
      )
      .pipe(
        Effect.mapError((cause) => {
          if (!isHelperResourceFailure(cause.cause)) return cause;
          return authSupportError(
            ANTIGRAVITY_HELPER_RESOURCE_MESSAGE,
            new AntigravityHelperResourceError({ code: cause.cause.code, cause }),
          );
        }),
      );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 4_096 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 4_096 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (
      Number(exitCode) !== 0 ||
      stdout.bytes !== 0 ||
      stdout.truncated ||
      stderr.truncated ||
      stderr.text !== `${ANTIGRAVITY_AUTH_BROWSER_MARKER}"${browserPreflightUrl}"\n`
    ) {
      return yield* authSupportError("Antigravity browser suppression could not be verified.");
    }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () =>
        Effect.fail(authSupportError("Antigravity browser suppression verification timed out.")),
    }),
    Effect.mapError((error) =>
      error._tag === "AcpTransportError"
        ? error
        : authSupportError("Antigravity browser suppression could not be verified.", error),
    ),
  );

  for (const directory of [geminiHome, acpDirectory]) {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          authSupportError("The Antigravity profile directory could not be created."),
        ),
      );
    if (platform !== "win32") {
      yield* fs
        .chmod(directory, 0o700)
        .pipe(
          Effect.mapError(() =>
            authSupportError("The Antigravity profile directory permissions could not be set."),
          ),
        );
    }
  }
  yield* fs
    .writeFileString(path.join(acpDirectory, "settings.json"), antigravityProfileSettings(auth))
    .pipe(
      Effect.mapError(() =>
        authSupportError("The Antigravity profile settings could not be written."),
      ),
    );
  const skillsSync = yield* syncAntigravityUserSkillsConfig({
    profileDirectory: geminiHome,
    userHome,
  });
  yield* linkAntigravityUserConfig({
    profileDirectory: geminiHome,
    userHome,
    platform,
    linkSkillDirectories: skillsSync !== "synced",
  });
  if (platform === "win32") {
    yield* copyAntigravityUserConfigFiles({
      profileDirectory: geminiHome,
      userHome,
      clearLegacySkillsCopy: skillsSync !== "failed",
    });
  }
  const codeModeAgentReady = yield* syncAntigravityCodeModePlugin({
    profileDirectory: geminiHome,
    userHome,
    enabled: input.codeMode === true,
    runtimeExecutablePath,
    environment,
  });
  return codeModeAgentReady ? { ...profile, codeModeAgentReady } : profile;
});

export function buildAntigravityAcpSpawnInput(input: {
  readonly installation: { readonly executablePath: string };
  readonly profile: AntigravityProfile;
  readonly cwd: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly auth?: AntigravityAuthConfig;
  readonly logFile?: string | undefined;
  readonly agent?: string | undefined;
  readonly orchestrator?: AntigravityOrchestrator | undefined;
}): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: input.installation.executablePath,
    args: [
      ...(input.orchestrator
        ? ["--settings", encodeOrchestratorSettings({ orchestrator: input.orchestrator })]
        : []),
      "acp",
      "--gemini-dir",
      input.profile.geminiHome,
      "--app-data-dir",
      // The CLI joins this beneath gemini-dir, including when the value is absolute.
      "antigravity-acp",
      ...(input.agent ? ["--agent", input.agent] : []),
      ...(input.logFile === undefined ? [] : ["--log-file", input.logFile]),
    ],
    cwd: input.cwd,
    env: antigravityEnvironment(
      input.profile,
      input.baseEnv ?? process.env,
      input.auth ?? ANTIGRAVITY_PERSONAL_AUTH,
    ),
    extendEnv: false,
  };
}

/** Where `agy acp --login` sends Google; the page shows a code the user pastes back. */
const ANTIGRAVITY_CODE_REDIRECT_URI = "https://antigravity.google/oauth-callback";

export const parseAntigravityAuthorizationUrl = Effect.fn("parseAntigravityAuthorizationUrl")(
  function* (
    authorizationUrl: string,
    kind: "loopback" | "code" = "loopback",
  ): Effect.fn.Return<AntigravityAuthorizationUrl, AcpErrors.AcpError> {
    const invalidUrl = () =>
      authSupportError("Antigravity returned an invalid Google sign-in URL.");
    if (authorizationUrl.length > maxAuthorizationUrlLength || /\s/.test(authorizationUrl)) {
      return yield* invalidUrl();
    }
    const url = yield* decodeUrl(authorizationUrl).pipe(Effect.mapError(invalidUrl));
    const state = url.searchParams.get("state");
    const redirectUri = url.searchParams.get("redirect_uri");
    if (
      url.origin !== "https://accounts.google.com" ||
      url.pathname !== (kind === "loopback" ? "/o/oauth2/v2/auth" : "/o/oauth2/auth") ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      url.searchParams.getAll("state").length !== 1 ||
      url.searchParams.getAll("redirect_uri").length !== 1 ||
      url.searchParams.getAll("response_type").length !== 1 ||
      url.searchParams.get("response_type") !== "code" ||
      state === null ||
      state.length === 0 ||
      state.length > 512 ||
      /\s/.test(state) ||
      redirectUri === null ||
      (kind === "loopback"
        ? !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/.test(redirectUri)
        : redirectUri !== ANTIGRAVITY_CODE_REDIRECT_URI)
    ) {
      return yield* invalidUrl();
    }
    if (kind === "code") return { authorizationUrl, redirectUri, state };
    const redirect = yield* decodeUrl(redirectUri).pipe(Effect.mapError(invalidUrl));
    if (Number(redirect.port) < 1_024) return yield* invalidUrl();
    return { authorizationUrl, redirectUri, state };
  },
);

/**
 * What `agy acp --login` reads after its link: the code the Antigravity page shows, or that page's
 * URL, which must answer this sign-in. Undefined for anything else, including any line break.
 */
export function antigravityLoginResponse(
  pending: AntigravityAuthorizationUrl,
  response: string,
): string | undefined {
  const value = response.trim();
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  if (value.length > maxAuthorizationUrlLength || /\s/.test(value)) return undefined;
  const url = URL.parse(value);
  if (
    url === null ||
    `${url.origin}${url.pathname}` !== pending.redirectUri ||
    url.username !== "" ||
    url.password !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== pending.state ||
    url.searchParams.getAll("code").length !== 1 ||
    !url.searchParams.get("code")
  ) {
    return undefined;
  }
  return value;
}

export function makeAntigravityStdoutTransform(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  const handleLine = Effect.fn("antigravityAuthSupport.handleStdoutLine")(function* (
    line: Uint8Array,
  ) {
    if (!authPrefixBytes.every((byte, index) => line[index] === byte)) return [line];
    const message = new TextDecoder().decode(line).replace(/\r?\n$/, "");
    const request = yield* parseAntigravityAuthorizationUrl(
      message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length),
    );
    if (!input.onAuthorizationUrl) {
      return yield* authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE);
    }
    yield* input.onAuthorizationUrl(request.authorizationUrl);
    return [];
  });

  return (
    stdout: ChildProcessSpawner.ChildProcessHandle["stdout"],
  ): Stream.Stream<Uint8Array, PlatformError.PlatformError | AcpErrors.AcpError> =>
    Stream.suspend(() => {
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      const finishLine = () => {
        const line = Buffer.concat(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
        return line;
      };
      return stdout.pipe(
        Stream.mapEffect(
          Effect.fn("antigravityAuthSupport.splitStdoutLines")(function* (chunk: Uint8Array) {
            const lines: Uint8Array[] = [];
            let offset = 0;
            while (offset < chunk.byteLength) {
              const newline = chunk.indexOf(10, offset);
              const end = newline === -1 ? chunk.byteLength : newline + 1;
              const part = chunk.subarray(offset, end);
              if (pendingBytes + part.byteLength > maxStdoutLineBytes) {
                return yield* authSupportError(
                  "Antigravity sent a protocol line that is too large.",
                );
              }
              pending.push(part);
              pendingBytes += part.byteLength;
              if (newline !== -1) lines.push(finishLine());
              offset = end;
            }
            return lines;
          }),
        ),
        Stream.flatMap(Stream.fromIterable),
        Stream.concat(
          Stream.suspend(() => (pendingBytes > 0 ? Stream.succeed(finishLine()) : Stream.empty)),
        ),
        Stream.mapEffect(handleLine),
        Stream.flatMap(Stream.fromIterable),
      );
    });
}

export function makeAntigravityStderrHandler(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  let pending = "";
  // Untraced: this runs for every stderr line.
  const handleLine = Effect.fnUntraced(function* (line: string) {
    const message = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (message.length > maxBrowserHelperLineLength) return;
    const url = message.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)
      ? Effect.succeed(message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length))
      : message.startsWith(ANTIGRAVITY_AUTH_BROWSER_MARKER)
        ? decodeBrowserHelperUrl(message.slice(ANTIGRAVITY_AUTH_BROWSER_MARKER.length))
        : undefined;
    if (url === undefined) return;
    yield* url.pipe(
      Effect.flatMap(parseAntigravityAuthorizationUrl),
      Effect.matchEffect({
        onFailure: () => Effect.void,
        onSuccess: (request) =>
          input.onAuthorizationUrl
            ? input.onAuthorizationUrl(request.authorizationUrl)
            : Effect.fail(authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)),
      }),
    );
  });

  return Effect.fn("antigravityAuthSupport.handleStderr")(function* (text: string) {
    const lines = `${pending}${text}`.split("\n");
    pending = lines.pop() ?? "";
    if (pending.length > maxBrowserHelperLineLength) pending = "";
    yield* Effect.forEach(lines, handleLine, { discard: true });
  });
}
