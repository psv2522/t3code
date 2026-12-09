import type {
  ApplicationStoredEvent,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { turnItemCanChangeUserWait } from "@t3tools/shared/agentAwareness";

import {
  coalesceShellApplicationEvents,
  toShellApplicationEvent,
  type ShellApplicationEvent,
} from "./ShellStream.ts";

type ThreadShell = OrchestrationV2ThreadShell;
type ThreadEvent = Extract<ShellApplicationEvent, { readonly event: unknown }>;
type StoredThreadEvent = Extract<ApplicationStoredEvent, { readonly event: unknown }>["event"];

/** What a live event changed, kept after its body is dropped. */
interface ReadHints {
  /** Every update only appended text to these messages or items. */
  readonly tokenStreams?: ReadonlyArray<string>;
  /** The update only moved the shell's item counters (a tool call). */
  readonly counterOnly?: true;
}

type HintedShellEvent = ShellApplicationEvent & ReadHints;

const MAX_TRACKED_TOKEN_STREAMS = 512;
const COUNTER_ONLY_SHELL_REFRESH_MS = 3_000;
const MAX_CACHED_SHELLS = 128;
const SHARED_SHELL_TTL_MS = 1_000;

const COUNTER_ONLY_TURN_ITEM_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
]);

/**
 * Text bodies are not part of a shell, so once a shell has counted a streaming message or item,
 * further tokens cannot change it.
 */
function tokenStreamKey(event: StoredThreadEvent): string | undefined {
  if (event.type === "message.updated") {
    const { payload } = event;
    return payload?.streaming && payload.role === "assistant" ? `message:${payload.id}` : undefined;
  }
  if (event.type !== "turn-item.updated") return undefined;
  const { payload } = event;
  return (payload?.type === "assistant_message" || payload?.type === "reasoning") &&
    payload.streaming &&
    !turnItemCanChangeUserWait(payload)
    ? `item:${payload.id}`
    : undefined;
}

/**
 * Tool calls during a run change only `itemCount`/`visibleItemCount`, which clients read only
 * as zero or non-zero. Their shell refresh can wait for the next meaningful event.
 */
function isCounterOnlyEvent(event: StoredThreadEvent): boolean {
  if (event.type !== "turn-item.updated") return false;
  const type = event.payload?.type;
  return type !== undefined && COUNTER_ONLY_TURN_ITEM_TYPES.has(type);
}

function hintedShellEvent(stored: ApplicationStoredEvent): HintedShellEvent {
  const projected = toShellApplicationEvent(stored);
  if ("aggregateKind" in stored) return projected;
  const token = tokenStreamKey(stored.event);
  return {
    ...projected,
    ...(token !== undefined && { tokenStreams: [token] }),
    ...(isCounterOnlyEvent(stored.event) && { counterOnly: true }),
  };
}

interface MergedHints {
  readonly tokens: ReadonlySet<string>;
  readonly counterOnly: boolean;
}

/** A coalesced event may skip its read only when every event it stands for was a hint. */
function mergeHints(events: ReadonlyArray<HintedShellEvent>) {
  const merged = new Map<ThreadId, MergedHints | null>();
  for (const stored of events) {
    if ("aggregateKind" in stored) continue;
    const { threadId } = stored.event;
    const previous = merged.get(threadId);
    if (previous === null) continue;
    if (stored.tokenStreams === undefined && stored.counterOnly !== true) {
      merged.set(threadId, null);
      continue;
    }
    merged.set(threadId, {
      tokens: new Set([...(previous?.tokens ?? []), ...(stored.tokenStreams ?? [])]),
      counterOnly: previous?.counterOnly === true || stored.counterOnly === true,
    });
  }
  return merged;
}

function remember<K, V>(memory: Map<K, V>, key: K, value: V, limit: number): void {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > limit) memory.delete(memory.keys().next().value as K);
}

interface SharedShellEntry {
  readonly sequence: number;
  readonly at: number;
  readonly shell: ThreadShell | null;
}

const sharedShellsByOwner = new WeakMap<object, Map<ThreadId, SharedShellEntry>>();

/**
 * Decides which thread shells a shell subscription must read for a batch of live events. Token
 * and counter-only updates reuse the held shell; subscribers of one `owner` share fresh reads.
 */
export function makeShellReadPlanner(owner: object) {
  const knownTokens = new Map<string, true>();
  const held = new Map<ThreadId, { readonly shell: ThreadShell; readonly readAt: number }>();
  const shared = sharedShellsByOwner.get(owner) ?? new Map<ThreadId, SharedShellEntry>();
  sharedShellsByOwner.set(owner, shared);

  const heldShell = (threadId: ThreadId, hints: MergedHints | null | undefined, now: number) => {
    if (!hints) return undefined;
    for (const token of hints.tokens) if (!knownTokens.has(token)) return undefined;
    const entry = held.get(threadId);
    if (entry === undefined) return undefined;
    if (
      hints.counterOnly &&
      (now - entry.readAt >= COUNTER_ONLY_SHELL_REFRESH_MS || entry.shell.blockedOnThreadWait)
    ) {
      return undefined;
    }
    return entry.shell;
  };

  const sharedShell = (threadId: ThreadId, sequence: number, now: number) => {
    const entry = shared.get(threadId);
    return entry !== undefined && entry.sequence >= sequence && now - entry.at < SHARED_SHELL_TTL_MS
      ? entry
      : undefined;
  };

  const hold = (
    threadId: ThreadId,
    hints: MergedHints | null | undefined,
    shell: ThreadShell | null,
    now: number,
  ) => {
    if (shell === null || shell.archivedAt !== null) {
      held.delete(threadId);
      return;
    }
    const entry = held.get(threadId);
    // Answering from the held shell must not restart its refresh window.
    remember(
      held,
      threadId,
      entry !== undefined && entry.shell === shell ? entry : { shell, readAt: now },
      MAX_CACHED_SHELLS,
    );
    for (const token of hints?.tokens ?? []) {
      remember(knownTokens, token, true, MAX_TRACKED_TOKEN_STREAMS);
    }
  };

  return {
    /** Retains a live event for shell projection, keeping what decides whether it needs a read. */
    project: hintedShellEvent,
    /** Coalesces a batch and answers what it can without reading; `settle` each read made. */
    plan(batch: ReadonlyArray<HintedShellEvent>, now: number) {
      const events = coalesceShellApplicationEvents(batch);
      const hints = mergeHints(batch);
      const answered = new Map<ThreadId, ThreadShell | null>();
      const unread: Array<ThreadId> = [];
      for (const stored of events) {
        if ("aggregateKind" in stored) continue;
        const { threadId } = stored.event;
        const fromHeld = heldShell(threadId, hints.get(threadId), now);
        if (fromHeld !== undefined) {
          answered.set(threadId, fromHeld);
          continue;
        }
        const fromShared = sharedShell(threadId, stored.sequence, now);
        if (fromShared === undefined) {
          unread.push(threadId);
          continue;
        }
        answered.set(threadId, fromShared.shell);
        hold(threadId, hints.get(threadId), fromShared.shell, now);
      }
      return {
        events,
        unread,
        /** The shell for a thread answered without a read; `undefined` when it must be read. */
        answered: (threadId: ThreadId) => answered.get(threadId),
        settle(stored: ThreadEvent, shell: ThreadShell | null) {
          const { threadId } = stored.event;
          const entry = shared.get(threadId);
          if (
            entry === undefined ||
            entry.sequence <= stored.sequence ||
            now - entry.at >= SHARED_SHELL_TTL_MS
          ) {
            remember(
              shared,
              threadId,
              { sequence: stored.sequence, at: now, shell },
              MAX_CACHED_SHELLS,
            );
          }
          hold(threadId, hints.get(threadId), shell, now);
        },
      };
    },
  };
}
