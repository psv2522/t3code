// oxlint-disable effecttsgo/node-builtin-import -- This macOS platform boundary spawns the native modifier-key poller with Node.

import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

import type { SnapShotModifier } from "@t3tools/contracts/settings";

import { JXA_STDIN_ARGS, sendJxaScript } from "../electron/MacJxa.ts";
import pollerScript from "./modifierPair.jxa.js?raw";

const MAC_MODIFIER_PAIR_DEVICE_MASKS: Record<SnapShotModifier, readonly [number, number]> = {
  shift: [0x2, 0x4],
  control: [0x1, 0x2000],
  alt: [0x20, 0x40],
  meta: [0x8, 0x10],
};

function runPoller(
  poller: NodeChildProcess.ChildProcessByStdio<NodeStream.Writable, null, NodeStream.Readable>,
  onTrigger: () => void,
  onFailure: (error: Error) => void,
): Promise<() => void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stopped = false;
    let buffered = "";
    const stop = () => {
      if (stopped) return;
      stopped = true;
      poller.kill();
    };
    const fail = (error: Error) => {
      if (stopped) return;
      if (settled) {
        stop();
        onFailure(error);
        return;
      }
      settled = true;
      stop();
      reject(error);
    };

    poller.stderr.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        const message = line.trim();
        if (message === "ready" && !settled) {
          settled = true;
          resolve(stop);
          continue;
        }
        if (message !== "trigger" || !settled || stopped) continue;
        try {
          onTrigger();
        } catch {}
      }
    });
    poller.once("error", (error) => {
      fail(error);
    });
    poller.once("exit", (code) => {
      fail(new Error(`Snapshot shortcut helper exited with code ${code}`));
    });
  });
}

// The native helper polls the same CoreGraphics state as the script but needs no scripting runtime.
// A helper that cannot start falls back to the script.
export async function startMacModifierPairShortcutProcess(
  modifier: SnapShotModifier,
  onTrigger: () => void,
  onFailure: (error: Error) => void,
  helperPath?: string,
  onHelperUnavailable?: (error: unknown) => void,
): Promise<() => void> {
  const [left, right] = MAC_MODIFIER_PAIR_DEVICE_MASKS[modifier];
  if (helperPath !== undefined) {
    try {
      return await runPoller(
        NodeChildProcess.spawn(helperPath, [String(left), String(right)], {
          stdio: ["pipe", "ignore", "pipe"],
        }),
        onTrigger,
        onFailure,
      );
    } catch (error) {
      onHelperUnavailable?.(error);
    }
  }
  const poller = NodeChildProcess.spawn(
    "/usr/bin/osascript",
    [...JXA_STDIN_ARGS, String(left), String(right)],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  sendJxaScript(poller.stdin, pollerScript);
  return runPoller(poller, onTrigger, onFailure);
}
