// @effect-diagnostics nodeBuiltinImport:off -- Pure path math against an in-memory Downloads folder.
import * as NodePath from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  attachSessionDownloads,
  createDownloadPathReserver,
  type DownloadItem,
  type DownloadSession,
} from "./DesktopDownloadPaths.ts";

const directory = "/Downloads";
const path = NodePath.posix;

const makeReserver = (existing: readonly string[] = []) => {
  const files = new Set(existing.map((name) => path.join(directory, name)));
  let ids = 0;
  return createDownloadPathReserver({
    directory: () => directory,
    path,
    exists: (target) => files.has(target),
    randomId: () => `id-${(ids += 1)}`,
  });
};

const nameOf = (reservation: { readonly path: string }) => path.basename(reservation.path);

describe("createDownloadPathReserver", () => {
  it("gives concurrent downloads of the same name, in any case or normalization, their own names", () => {
    const reserver = makeReserver();
    const first = reserver.reserve("clip.mp4");
    const second = reserver.reserve("CLIP.mp4");
    const composed = reserver.reserve("caf\u00e9.mp4");
    const decomposed = reserver.reserve("cafe\u0301.mp4");
    expect([first, second, composed, decomposed].map(nameOf)).toEqual([
      "clip.mp4",
      "CLIP (1).mp4",
      "caf\u00e9.mp4",
      "cafe\u0301 (1).mp4",
    ]);
  });

  it("reuses a name once its download releases it", () => {
    const reserver = makeReserver();
    const first = reserver.reserve("clip.mp4");
    reserver.reserve("clip.mp4");
    first.release();
    expect(nameOf(reserver.reserve("clip.mp4"))).toBe("clip.mp4");
    expect(nameOf(reserver.reserve("clip.mp4"))).toBe("clip (2).mp4");
  });

  it("never picks a name already on disk", () => {
    const reserver = makeReserver(["clip.mp4", "clip (1).mp4"]);
    expect(nameOf(reserver.reserve("clip.mp4"))).toBe("clip (2).mp4");
  });

  it("names a file without a stem", () => {
    expect(nameOf(makeReserver().reserve(""))).toBe("download");
  });

  it("falls back to a random suffix after 99 numbered names", () => {
    const taken = ["clip.mp4", ...Array.from({ length: 99 }, (_, n) => `clip (${n + 1}).mp4`)];
    expect(nameOf(makeReserver(taken).reserve("clip.mp4"))).toBe("clip (id-1).mp4");
  });

  it("keeps a suffixed 255-byte name within the limit, shortening the stem before the extension", () => {
    const longStem = `${"a".repeat(251)}.mp4`;
    expect(nameOf(makeReserver([longStem]).reserve(longStem))).toBe(`${"a".repeat(247)} (1).mp4`);

    const longExtension = `a.${"b".repeat(253)}`;
    const renamed = nameOf(makeReserver([longExtension]).reserve(longExtension));
    expect(renamed).toBe(`a (1).${"b".repeat(249)}`);
    expect(Buffer.byteLength(renamed)).toBeLessThanOrEqual(255);
  });

  it("truncates multibyte names on whole characters", () => {
    const longName = `${"\u00e9".repeat(125)}.txt`;
    const renamed = nameOf(makeReserver([longName]).reserve(longName));
    expect(renamed).toBe(`${"\u00e9".repeat(123)} (1).txt`);
    expect(Buffer.byteLength(renamed)).toBeLessThanOrEqual(255);
  });
});

describe("attachSessionDownloads", () => {
  const makeSession = () => {
    const listeners: Array<(event: unknown, item: DownloadItem) => void> = [];
    const session: DownloadSession = { on: (_event, listener) => listeners.push(listener) };
    const download = (fileName: string) => {
      const savePaths: string[] = [];
      const finishers: Array<(event: unknown, state: string) => void> = [];
      for (const listener of listeners) {
        listener(
          {},
          {
            getFilename: () => fileName,
            setSavePath: (savePath) => void savePaths.push(savePath),
            once: (_event, finisher) => finishers.push(finisher),
          },
        );
      }
      return {
        savePaths,
        finish: (state: string) => finishers.forEach((finisher) => finisher({}, state)),
      };
    };
    return { session, listeners, download };
  };

  it("attaches once per session", () => {
    const { session, listeners } = makeSession();
    const reserver = makeReserver();
    attachSessionDownloads(session, reserver, vi.fn());
    attachSessionDownloads(session, reserver, vi.fn());
    expect(listeners).toHaveLength(1);
  });

  it("releases each name when its download ends and reveals only completed ones", () => {
    const { session, download } = makeSession();
    const onCompleted = vi.fn();
    attachSessionDownloads(session, makeReserver(), onCompleted);

    const cancelled = download("clip.mp4");
    const concurrent = download("clip.mp4");
    cancelled.finish("cancelled");
    const completed = download("clip.mp4");
    completed.finish("completed");

    expect([...cancelled.savePaths, ...concurrent.savePaths, ...completed.savePaths]).toEqual([
      "/Downloads/clip.mp4",
      "/Downloads/clip (1).mp4",
      "/Downloads/clip.mp4",
    ]);
    expect(onCompleted.mock.calls).toEqual([["/Downloads/clip.mp4"]]);
  });
});
