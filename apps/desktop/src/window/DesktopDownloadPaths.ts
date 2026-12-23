import type * as Path from "effect/Path";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- will-download needs its save path synchronously.
import * as NodeFS from "node:fs";

export interface DownloadPathReservation {
  readonly path: string;
  readonly release: () => void;
}

export interface DownloadPathReserver {
  readonly reserve: (fileName: string) => DownloadPathReservation;
}

export interface DownloadItem {
  readonly getFilename: () => string;
  readonly setSavePath: (savePath: string) => void;
  readonly once: (event: "done", listener: (event: unknown, state: string) => void) => unknown;
}

export interface DownloadSession {
  readonly on: (
    event: "will-download",
    listener: (event: unknown, item: DownloadItem) => void,
  ) => unknown;
}

const MAX_NAME_BYTES = 255;
const MAX_NUMBERED_ATTEMPTS = 100;

const utf8 = new TextEncoder();
const byteLength = (text: string) => utf8.encode(text).length;

const truncateToBytes = (text: string, maxBytes: number) => {
  let budget = maxBytes;
  let kept = "";
  for (const char of text) {
    budget -= byteLength(char);
    if (budget < 0) break;
    kept += char;
  }
  return kept;
};

// macOS and Windows ignore case in names, and macOS also ignores Unicode normalization.
const reservationKey = (filePath: string) => filePath.normalize("NFC").toLowerCase();

export const createDownloadPathReserver = (options: {
  readonly directory: () => string;
  readonly path: Pick<Path.Path, "basename" | "extname" | "join">;
  readonly exists?: (target: string) => boolean;
  readonly randomId?: () => string;
}): DownloadPathReserver => {
  const { path } = options;
  const exists = options.exists ?? NodeFS.existsSync;
  // @effect-diagnostics-next-line cryptoRandomUUID:off -- will-download needs its save path synchronously.
  const randomId = options.randomId ?? (() => crypto.randomUUID());
  const reserved = new Set<string>();

  const claim = (target: string): DownloadPathReservation => {
    const key = reservationKey(target);
    reserved.add(key);
    return { path: target, release: () => reserved.delete(key) };
  };

  const reserve = (fileName: string) => {
    const directory = options.directory();
    const extension = path.extname(fileName);
    const stem = path.basename(fileName, extension) || "download";
    const [stemHead = ""] = stem;
    // A suffix shortens the stem first, then the extension, so the name fits in 255 bytes.
    const nameWith = (suffix: string) => {
      const budget = MAX_NAME_BYTES - byteLength(suffix);
      const kept = truncateToBytes(extension, budget - byteLength(stemHead));
      return `${truncateToBytes(stem, budget - byteLength(kept))}${suffix}${kept}`;
    };
    for (let attempt = 0; attempt < MAX_NUMBERED_ATTEMPTS; attempt += 1) {
      const target = path.join(directory, nameWith(attempt === 0 ? "" : ` (${attempt})`));
      if (!reserved.has(reservationKey(target)) && !exists(target)) return claim(target);
    }
    return claim(path.join(directory, nameWith(` (${randomId()})`)));
  };

  return { reserve };
};

const attachedSessions = new WeakSet<DownloadSession>();

/** Saves each download straight into the reserver's directory instead of asking where. */
export const attachSessionDownloads = (
  session: DownloadSession,
  reserver: DownloadPathReserver,
  onCompleted: (savePath: string) => void,
): void => {
  if (attachedSessions.has(session)) return;
  attachedSessions.add(session);
  session.on("will-download", (_event, item) => {
    const reservation = reserver.reserve(item.getFilename());
    try {
      item.setSavePath(reservation.path);
    } catch (error) {
      reservation.release();
      throw error;
    }
    item.once("done", (_doneEvent, state) => {
      reservation.release();
      if (state === "completed") onCompleted(reservation.path);
    });
  });
};
