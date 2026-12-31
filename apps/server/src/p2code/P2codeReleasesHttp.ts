import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  type CliArchivePlatformKey,
} from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { resolveP2codeOutDir, resolveP2codeUpdateScript } from "./P2codeUpdate.ts";

const P2CODE_RELEASES_ROUTE_PREFIX = "/api/p2code/releases";

const P2CODE_TAG_PATTERN = /^v(\d+\.\d+\.\d+-nightly\.99\d{6}\.\d+)$/;

const SUPPORTED_PLATFORM_KEYS: ReadonlyArray<CliArchivePlatformKey> = [
  "darwin-arm64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
];

function parseReleaseRequest(pathname: string): {
  readonly tag: string;
  readonly version: string;
  readonly fileName: string;
  readonly contentType: string;
} | null {
  if (!pathname.startsWith(`${P2CODE_RELEASES_ROUTE_PREFIX}/`)) return null;
  const segments = pathname.slice(`${P2CODE_RELEASES_ROUTE_PREFIX}/`.length).split("/");
  if (segments.length !== 2 || !segments[0] || !segments[1]) return null;
  let tag: string;
  let fileName: string;
  try {
    tag = decodeURIComponent(segments[0]);
    fileName = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }
  const version = P2CODE_TAG_PATTERN.exec(tag)?.[1];
  if (version === undefined) return null;
  if (fileName === CLI_RELEASE_CHECKSUMS_FILE) {
    return { tag, version, fileName, contentType: "text/plain; charset=utf-8" };
  }
  const isArchive = SUPPORTED_PLATFORM_KEYS.some(
    (key) => cliArchiveFileName(version, key) === fileName,
  );
  if (!isArchive) return null;
  return {
    tag,
    version,
    fileName,
    contentType: fileName.endsWith(".zip") ? "application/zip" : "application/gzip",
  };
}

function parseByteRange(header: string, size: bigint) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const first = match[1] ? BigInt(match[1]) : null;
  const last = match[2] ? BigInt(match[2]) : null;
  if (first !== null && last !== null && last < first) return null;
  if (size === 0n || (first !== null && first >= size) || (first === null && last === 0n)) {
    return { _tag: "Unsatisfiable" as const };
  }
  const start = first ?? (last! >= size ? 0n : size - last!);
  const end = first === null || last === null || last >= size ? size - 1n : last;
  if (!Number.isSafeInteger(Number(start)) || !Number.isSafeInteger(Number(end))) {
    return { _tag: "Unsatisfiable" as const };
  }
  return {
    _tag: "Range" as const,
    offset: start,
    bytesToRead: end - start + 1n,
    contentRange: `bytes ${start}-${end}/${size}`,
  };
}

const isContainedIn = (path: Path.Path, root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const notFound = () => HttpServerResponse.text("Not Found", { status: 404 });

export const layer = HttpRouter.add(
  "GET",
  `${P2CODE_RELEASES_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    if (
      Option.isNone(
        yield* resolveP2codeUpdateScript.pipe(Effect.orElseSucceed(() => Option.none<string>())),
      )
    ) {
      return notFound();
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawPathname = request.url.split("?", 1)[0] ?? "";
    const parsed = parseReleaseRequest(rawPathname);
    if (parsed === null) {
      return notFound();
    }

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const buildsDir = path.join(yield* resolveP2codeOutDir, "builds");
    const candidate = path.join(buildsDir, parsed.version, "release", parsed.tag, parsed.fileName);
    const resolvedBuilds = yield* fs.realPath(buildsDir).pipe(Effect.option);
    const resolvedFile = yield* fs.realPath(candidate).pipe(Effect.option);
    if (
      Option.isNone(resolvedBuilds) ||
      Option.isNone(resolvedFile) ||
      !isContainedIn(path, resolvedBuilds.value, resolvedFile.value)
    ) {
      return notFound();
    }

    const info = yield* fs.stat(resolvedFile.value).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") {
      return notFound();
    }

    const size = info.value.size;
    const headers: Record<string, string> = {
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": parsed.contentType,
      "x-content-type-options": "nosniff",
    };

    const method = request.method === "HEAD" ? "HEAD" : "GET";
    let status = 200;
    let offset = 0n;
    let bytesToRead: bigint | undefined;
    const rangeHeader = request.headers.range;
    if (method === "GET" && typeof rangeHeader === "string" && rangeHeader.trim() !== "") {
      const range = parseByteRange(rangeHeader, size);
      if (range?._tag === "Unsatisfiable") {
        return HttpServerResponse.empty({
          status: 416,
          headers: { ...headers, "content-range": `bytes */${size}` },
        });
      }
      if (range?._tag === "Range") {
        status = 206;
        offset = range.offset;
        bytesToRead = range.bytesToRead;
        headers["content-range"] = range.contentRange;
      }
    }

    const length = bytesToRead ?? size;
    if (method === "HEAD") {
      return HttpServerResponse.stream(Stream.empty, {
        status,
        headers,
        contentLength: Number(length),
        contentType: parsed.contentType,
      });
    }

    return HttpServerResponse.stream(
      fs.stream(resolvedFile.value, {
        offset,
        ...(bytesToRead === undefined ? {} : { bytesToRead }),
      }),
      {
        status,
        headers,
        contentLength: Number(length),
        contentType: parsed.contentType,
      },
    );
  }),
);
