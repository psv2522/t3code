import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Mime from "effect/http/Mime";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Electron from "electron";

import type { CustomFrontendSource } from "../app/DesktopCustomFrontend.ts";
import { unavailableHtml } from "../window/DesktopFrontendPages.ts";
import { proxyRequest } from "./FrontendServer.ts";

export const DESKTOP_HOST = "app";
const DESKTOP_PRODUCTION_SCHEME = "t3code";
const DESKTOP_DEVELOPMENT_SCHEME = "t3code-dev";

export function getDesktopScheme(isDevelopment: boolean): string {
  return isDevelopment ? DESKTOP_DEVELOPMENT_SCHEME : DESKTOP_PRODUCTION_SCHEME;
}

export function getDesktopOrigin(isDevelopment: boolean): string {
  return `${getDesktopScheme(isDevelopment)}://${DESKTOP_HOST}`;
}

export function getDesktopUrl(isDevelopment: boolean): string {
  return `${getDesktopOrigin(isDevelopment)}/`;
}

export class ElectronProtocolRegistrationError extends Schema.TaggedError<ElectronProtocolRegistrationError>()(
  "ElectronProtocolRegistrationError",
  {
    scheme: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to register Electron protocol scheme "${this.scheme}".`;
  }
}

export class ElectronProtocolUnregistrationError extends Schema.TaggedError<ElectronProtocolUnregistrationError>()(
  "ElectronProtocolUnregistrationError",
  {
    scheme: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to unregister Electron protocol scheme "${this.scheme}".`;
  }
}

export type DesktopProtocolRegistrationInput = {
  readonly scheme: string;
  readonly clerkFrontendApiHostname: string | undefined;
  readonly custom: () => CustomFrontendSource | undefined;
} & ({ readonly assetDirectory: string } | { readonly targetOrigin: URL });

export class ElectronProtocol extends Context.Service<
  ElectronProtocol,
  {
    readonly registerDesktopProtocol: (
      input: DesktopProtocolRegistrationInput,
    ) => Effect.Effect<void, ElectronProtocolRegistrationError, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronProtocol") {}

function makeDesktopContentSecurityPolicy(input: DesktopProtocolRegistrationInput): string {
  const clerkOrigin = input.clerkFrontendApiHostname
    ? `https://${input.clerkFrontendApiHostname}`
    : undefined;
  const scriptSources = [
    "'self'",
    "'unsafe-inline'",
    "'wasm-unsafe-eval'",
    ...(clerkOrigin ? [clerkOrigin] : []),
    "https://challenges.cloudflare.com",
  ];

  // User-configured environment origins are unknown here, so allow supported network schemes.
  // GLTFLoader fetches embedded textures through blob URLs.
  const connectSources = ["'self'", "blob:", "http:", "https:", "ws:", "wss:"];

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    `connect-src ${connectSources.join(" ")}`,
    `img-src 'self' ${input.scheme}: blob: data: http: https:`,
    `media-src 'self' ${input.scheme}: blob: http: https:`,
    "style-src 'self' 'unsafe-inline'",
    `font-src 'self' ${input.scheme}: data:`,
    "worker-src 'self' blob:",
    "frame-src 'self' blob: http: https:",
    "object-src 'self' blob: http: https:",
    "form-action 'self'",
  ].join("; ");
}

function withContentSecurityPolicy(response: Response, policy: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", policy);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// Must run synchronously before Electron emits ready.
function registerDesktopSchemePrivilegesSync(): void {
  Electron.protocol.registerSchemesAsPrivileged([
    {
      scheme: DESKTOP_PRODUCTION_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        // Custom schemes must opt into V8 caching; dev URLs serve changing code.
        codeCache: true,
      },
    },
    {
      scheme: DESKTOP_DEVELOPMENT_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

const registerDesktopSchemePrivileges = Effect.sync(registerDesktopSchemePrivilegesSync).pipe(
  Effect.withSpan("desktop.electron.protocol.registerSchemePrivileges"),
);

export const layerSchemePrivileges = Layer.effectDiscard(registerDesktopSchemePrivileges);

const HASHED_ASSET_PATH = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9.]+$/;

const serveDesktopAsset = Effect.fn("desktop.protocol.serveAsset")(function* (
  request: Request,
  assetDirectory: string,
  local: boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const url = new URL(request.url);
  if (url.host !== DESKTOP_HOST) return new Response(null, { status: 404 });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405 });
  }
  const pathname = Option.getOrNull(Option.liftThrowable(decodeURIComponent)(url.pathname));
  if (pathname === null || pathname.includes("\0")) return new Response(null, { status: 400 });
  const root = path.resolve(assetDirectory);
  const assetPath = path.resolve(root, `.${pathname}`);
  if (assetPath !== root && !assetPath.startsWith(root + path.sep)) {
    return new Response(null, { status: 404 });
  }
  let filePath = assetPath;
  let stat = yield* fileSystem.stat(assetPath).pipe(Effect.orElseSucceed(() => null));
  if (stat?.type !== "File") {
    if (path.extname(assetPath) !== "" && !isDocumentRequest(request)) {
      return new Response(null, { status: 404 });
    }
    filePath = path.join(root, "index.html");
    stat = yield* fileSystem.stat(filePath).pipe(Effect.orElseSucceed(() => null));
  }
  if (stat?.type !== "File") return new Response(null, { status: 404 });
  let readPath = filePath;
  if (local) {
    const resolved = yield* fileSystem.realPath(filePath).pipe(Effect.orElseSucceed(() => null));
    if (resolved === null || !resolved.startsWith(root + path.sep)) {
      return new Response(null, { status: 404 });
    }
    readPath = resolved;
  }

  const modifiedAt = Option.getOrNull(stat.mtime);
  const size = Number(stat.size);
  const etag = `W/"${size.toString(16)}-${(modifiedAt?.getTime() ?? 0).toString(16)}"`;
  const hashed = filePath === assetPath && HASHED_ASSET_PATH.test(pathname);
  const headers = new Headers({
    "content-type": Option.getOrElse(Mime.getType(filePath), () => "application/octet-stream"),
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    etag,
  });
  if (modifiedAt !== null) headers.set("last-modified", modifiedAt.toUTCString());

  const ifNoneMatch = request.headers.get("if-none-match");
  const ifModifiedSince = request.headers.get("if-modified-since");
  const modifiedSince = ifModifiedSince === null ? Number.NaN : Date.parse(ifModifiedSince);
  const fresh =
    ifNoneMatch !== null
      ? ifNoneMatch.split(",").some((tag) => tag.trim() === etag || tag.trim() === "*")
      : modifiedAt !== null &&
        !Number.isNaN(modifiedSince) &&
        Math.floor(modifiedAt.getTime() / 1000) <= Math.floor(modifiedSince / 1000);
  if (fresh) return new Response(null, { status: 304, headers });

  headers.set("content-length", String(size));
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(Stream.toReadableStream(fileSystem.stream(readPath)), { headers });
});

function isDocumentRequest(request: Request) {
  const destination = request.headers.get("sec-fetch-dest");
  return destination === null
    ? request.headers.get("accept")?.includes("text/html") === true
    : destination === "document";
}

/** @public */
export const make = Effect.gen(function* () {
  const registered = yield* Ref.make(false);
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const runPromise = Effect.runPromiseWith(context);

  const registerDesktopProtocol = Effect.fn("desktop.electron.protocol.registerDesktopProtocol")(
    function* (input: DesktopProtocolRegistrationInput) {
      if (yield* Ref.get(registered)) return;

      const contentSecurityPolicy = makeDesktopContentSecurityPolicy(input);

      yield* Effect.acquireRelease(
        Effect.try({
          try: () => {
            Electron.protocol.handle(input.scheme, async (request) => {
              const custom = input.custom();
              const source = custom ?? input;
              const response = await runPromise(
                "assetDirectory" in source
                  ? serveDesktopAsset(request, source.assetDirectory, !!custom)
                  : proxyRequest(request, source, DESKTOP_HOST).pipe(
                      Effect.catchTags({
                        ElectronProtocolFetchError: (error) =>
                          custom
                            ? Effect.succeed(new Response(null, { status: 502 }))
                            : Effect.die(error.cause),
                      }),
                    ),
              );
              if (
                custom &&
                !response.ok &&
                request.method === "GET" &&
                isDocumentRequest(request)
              ) {
                await response.body?.cancel().catch(() => {});
                return new Response(unavailableHtml(custom), {
                  status: 503,
                  headers: {
                    "Content-Type": "text/html; charset=utf-8",
                    "Cache-Control": "no-store",
                    "Content-Security-Policy": contentSecurityPolicy,
                  },
                });
              }
              if ("assetDirectory" in source) {
                response.headers.set("Content-Security-Policy", contentSecurityPolicy);
                return response;
              }
              return withContentSecurityPolicy(response, contentSecurityPolicy);
            });
          },
          catch: (cause) => new ElectronProtocolRegistrationError({ scheme: input.scheme, cause }),
        }).pipe(Effect.andThen(Ref.set(registered, true))),
        () =>
          Effect.try({
            try: () => Electron.protocol.unhandle(input.scheme),
            catch: (cause) =>
              new ElectronProtocolUnregistrationError({
                scheme: input.scheme,
                cause,
              }),
          }).pipe(Effect.andThen(Ref.set(registered, false)), Effect.orDie),
      );
    },
  );

  return ElectronProtocol.of({ registerDesktopProtocol });
});

export const layer = Layer.effect(ElectronProtocol, make);
