import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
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

/**
 * Gives the host a turn between slices of a snapshot's rows. Set it where decoding blocks the UI;
 * unset decodes the rows at once, since a browser clamps and throttles the timers a yield needs.
 */
export const ThreadSnapshotDecodeYield = Context.Reference<Effect.Effect<void> | undefined>(
  "@t3tools/client-runtime/state/threadSnapshotHttp/ThreadSnapshotDecodeYield",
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
