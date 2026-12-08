import { useAtomValue } from "@effect/atom-react";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThread } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";

import { environmentThreadDetails } from "./threads";
import { useThreadSelection } from "./use-thread-selection";

const EMPTY_THREAD_PROJECTION_ATOM = Atom.make<EnvironmentThread | null>(null).pipe(
  Atom.withLabel("mobile-thread-projection:empty"),
);
const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-thread-structure:empty"),
);
const EMPTY_VISIBLE_TURN_ITEMS_ATOM = Atom.make<
  OrchestrationV2ThreadProjection["visibleTurnItems"]
>(Object.freeze([])).pipe(Atom.withLabel("mobile-thread-visible-turn-items:empty"));

export interface ThreadDetailTarget {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}

const EMPTY_THREAD_STATUS_ATOM = Atom.make<EnvironmentThreadState["status"]>(
  EMPTY_ENVIRONMENT_THREAD_STATE.status,
);
const EMPTY_THREAD_ERROR_ATOM = Atom.make<EnvironmentThreadState["error"]>(Option.none());
const EMPTY_THREAD_HISTORY_ATOM = Atom.make<EnvironmentThreadState["history"]>(
  EMPTY_ENVIRONMENT_THREAD_STATE.history,
);

const threadErrorAtomFamily = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make(
    (get) => get(environmentThreadDetails.stateAtom({ environmentId, threadId })).error,
  ).pipe(
    Atom.withEquality(Option.makeEquivalence((left: string, right: string) => left === right)),
    Atom.setIdleTTL(0),
    Atom.withLabel(`mobile-thread-error:${key}`),
  );
});

/**
 * The selected thread's load status, error, history window and structure. Each part holds
 * through streamed text, so a screen reading them does not re-render on every chunk.
 */
export function useSelectedThreadDetailMeta() {
  const { selectedThreadDetailRef: ref } = useThreadSelection();
  const status = useAtomValue(
    ref === null ? EMPTY_THREAD_STATUS_ATOM : environmentThreadDetails.statusAtom(ref),
  );
  const error = useAtomValue(
    ref === null
      ? EMPTY_THREAD_ERROR_ATOM
      : threadErrorAtomFamily(JSON.stringify([ref.environmentId, ref.threadId])),
  );
  const history = useAtomValue(
    ref === null ? EMPTY_THREAD_HISTORY_ATOM : environmentThreadDetails.historyAtom(ref),
  );
  const structure = useQuietThreadStructure(ref);
  return { status, error, history, structure: structure?.projection ?? null };
}

function useThreadProjection(target: ThreadDetailTarget): EnvironmentThread | null {
  return useAtomValue(
    target.environmentId === null || target.threadId === null
      ? EMPTY_THREAD_PROJECTION_ATOM
      : environmentThreadDetails.threadAtom({
          environmentId: target.environmentId,
          threadId: target.threadId,
        }),
  );
}

/** Keeps its value through streamed text; runs, sessions, and item status still update. */
export function useQuietThreadStructure(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStructure | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_STRUCTURE_ATOM : environmentThreadDetails.quietThreadAtom(ref),
  );
}

export function useSelectedThreadProjection(): EnvironmentThread | null {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadProjection({
    environmentId: selectedThreadDetailRef?.environmentId ?? null,
    threadId: selectedThreadDetailRef?.threadId ?? null,
  });
}

/** Visible turn items held through streamed assistant text; rows read it through useAssistantMessageText. */
export function useSelectedThreadTimelineTurnItems(): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const { selectedThreadDetailRef: ref } = useThreadSelection();
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.timelineVisibleTurnItemsAtom(ref),
  );
}

const EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM = Atom.make<string | null>(null);

/** One streaming assistant message's live text, or null when it is not streaming in this thread. */
export function useAssistantMessageText(
  ref: ScopedThreadRef | null,
  itemId: string | undefined,
): string | null {
  return useAtomValue(
    ref === null || itemId === undefined
      ? EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM
      : environmentThreadDetails.assistantMessageTextAtom(ref, itemId),
  );
}

const EMPTY_WORKTREE_PATH_ATOM = Atom.make<string | null>(null);
const EMPTY_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);

export function useThreadWorktreePath(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? EMPTY_WORKTREE_PATH_ATOM : environmentThreadDetails.worktreePathAtom(ref),
  );
}

export function useSelectedThreadWorktreePath() {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadWorktreePath(selectedThreadDetailRef);
}

export function useSelectedThreadPendingRequests() {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_PENDING_REQUESTS_ATOM
      : environmentThreadDetails.pendingRequestsAtom(selectedThreadDetailRef),
  );
}
