import type { OrchestrationV2ThreadDetailSnapshot, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { PreparedConnection } from "../connection/model.ts";

export type ThreadSnapshotHistoryMeta = {
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly latestLocalTurnOrdinal?: number | null;
  readonly historyGapCursor?: string;
};

export type ThreadSnapshotLoadResult =
  | {
      readonly _tag: "present";
      readonly snapshot: OrchestrationV2ThreadDetailSnapshot;
      readonly history?: ThreadSnapshotHistoryMeta;
    }
  | { readonly _tag: "missing" }
  | { readonly _tag: "unavailable" };

export type ThreadSnapshotLoadOptions = {
  readonly deferTurns?: boolean;
  /** Ask for `historyGapCursor`; see `TimelineHistoryGaps`. */
  readonly historyGap?: boolean;
};

/** Folds completed work groups longer than this in thread snapshots; unset keeps the server's. */
export const InlineWorkItemLimit = Context.Reference<number | undefined>(
  "@t3tools/client-runtime/state/threadSnapshotHttp/InlineWorkItemLimit",
  { defaultValue: () => undefined },
);

/** Past this many rows a mounted thread reloads its bounded window; older rows page back in. */
export const MountedThreadRowLimit = Context.Reference<number | undefined>(
  "@t3tools/client-runtime/state/threadSnapshotHttp/MountedThreadRowLimit",
  { defaultValue: () => undefined },
);

export class ThreadSnapshotLoader extends Context.Service<
  ThreadSnapshotLoader,
  {
    readonly load: (
      prepared: PreparedConnection,
      threadId: ThreadId,
      options?: ThreadSnapshotLoadOptions,
    ) => Effect.Effect<ThreadSnapshotLoadResult>;
  }
>()("@t3tools/client-runtime/state/threadSnapshotHttp/ThreadSnapshotLoader") {}
