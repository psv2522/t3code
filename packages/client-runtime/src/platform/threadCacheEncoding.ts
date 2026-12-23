import {
  OrchestrationV2ProjectedTurnItemJson,
  OrchestrationV2ThreadProjectionJson,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts/orchestrationV2";
import {
  omitLocalVisibleTurnItems,
  restoreLocalVisibleTurnItems,
} from "@t3tools/shared/orchestrationV2BoundedSnapshot";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  makeSlicedRowDecoder,
  ROWS_PER_CHUNK,
  WORK_SLICE_MS,
  yieldToHostTimer,
} from "./hostYield.ts";
import { makeJsonRowReader } from "./jsonRowReader.ts";
import {
  ORCHESTRATION_THREAD_CACHE_SCHEMA_VERSION,
  StoredOrchestrationThreadSnapshot,
} from "./orchestrationCache.ts";

// Older clients discard compact records, which only costs them a refetch. 8 can hold
// deferred-turn folds, which a client that reads only 6 would open as work-only folds.
export const COMPACT_THREAD_CACHE_SCHEMA_VERSION = 8 as const;

/**
 * A thread followed live keeps every item it streams, so its projection can grow
 * to hundreds of MB. Larger ones are not cached; reopening loads the bounded window.
 */
const THREAD_CACHE_MAX_JSON_LENGTH = 4 * 1024 * 1024;

const StoredCompactThreadSnapshot = StoredOrchestrationThreadSnapshot.mapFields((fields) => ({
  ...fields,
  // 6 predates deferred-turn folds, so it still reads.
  schemaVersion: Schema.Literals([6, COMPACT_THREAD_CACHE_SCHEMA_VERSION]),
  snapshot: fields.snapshot.mapFields((snapshotFields) => ({
    ...snapshotFields,
    // Required metadata prevents partial compact records from masquerading as full ones.
    turnItemsOmitLocalVisible: Schema.Boolean,
    turnItemCount: Schema.Int,
    visibleTurnItemCount: Schema.Int,
  })),
}));

class InvalidThreadCache extends Schema.TaggedError<InvalidThreadCache>()(
  "InvalidThreadCache",
  {},
) {}

const EncodedRows = Schema.Array(Schema.Unknown);
const ProjectionWithEncodedRows = OrchestrationV2ThreadProjectionJson.mapFields((fields) => ({
  ...fields,
  attempts: EncodedRows,
  nodes: EncodedRows,
  providerTurns: EncodedRows,
  checkpoints: EncodedRows,
  messages: EncodedRows,
  runs: EncodedRows,
  turnItems: EncodedRows,
  visibleTurnItems: EncodedRows,
}));
const withEncodedRows = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
): Omit<Fields, "projection"> & { readonly projection: typeof ProjectionWithEncodedRows } => ({
  ...fields,
  projection: ProjectionWithEncodedRows,
});
const FullEnvelope = StoredOrchestrationThreadSnapshot.mapFields((fields) => ({
  ...fields,
  snapshot: fields.snapshot.mapFields(withEncodedRows),
}));
const CompactEnvelope = StoredCompactThreadSnapshot.mapFields((fields) => ({
  ...fields,
  snapshot: fields.snapshot.mapFields(withEncodedRows),
}));
const encodeFullEnvelope = Schema.encodeEffect(Schema.fromJsonString(FullEnvelope));
const encodeCompactEnvelope = Schema.encodeEffect(Schema.fromJsonString(CompactEnvelope));
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeEnvelope = Schema.decodeUnknownEffect(Schema.Union([CompactEnvelope, FullEnvelope]));
// The other tables that grow with a thread's turns. A run's model selection needs the codec.
const { attempts, nodes, providerTurns, checkpoints } = OrchestrationV2ThreadProjectionJson.fields;
const TurnTables = Schema.Struct({ attempts, nodes, providerTurns, checkpoints });
const readTurnTables = makeJsonRowReader(TurnTables);
const NO_TURN_TABLES = { attempts: [], nodes: [], providerTurns: [], checkpoints: [] };
const hasTurnTables = Schema.is(
  Schema.Struct({
    snapshot: Schema.Struct({
      projection: Schema.Struct({
        attempts: Schema.Unknown,
        nodes: Schema.Unknown,
        providerTurns: Schema.Unknown,
        checkpoints: Schema.Unknown,
      }),
    }),
  }),
);

const decodeTurnTables = Schema.decodeUnknownEffect(TurnTables);
const decodeRecordEnvelope = Effect.fnUntraced(function* (record: unknown) {
  const rawTables = hasTurnTables(record) ? readTurnTables(record.snapshot.projection) : undefined;
  const envelope = yield* decodeEnvelope(
    rawTables !== undefined && hasTurnTables(record)
      ? {
          ...record,
          snapshot: {
            ...record.snapshot,
            projection: { ...record.snapshot.projection, ...NO_TURN_TABLES },
          },
        }
      : record,
  );
  const tables = rawTables ?? (yield* decodeTurnTables(envelope.snapshot.projection));
  return {
    ...envelope,
    snapshot: { ...envelope.snapshot, projection: { ...envelope.snapshot.projection, ...tables } },
  };
});
const encodeMessageChunk = Schema.encodeEffect(OrchestrationV2ThreadProjectionJson.fields.messages);
const encodeRunChunk = Schema.encodeEffect(OrchestrationV2ThreadProjectionJson.fields.runs);
const encodeAttemptChunk = Schema.encodeEffect(attempts);
const encodeNodeChunk = Schema.encodeEffect(nodes);
const encodeProviderTurnChunk = Schema.encodeEffect(providerTurns);
const encodeCheckpointChunk = Schema.encodeEffect(checkpoints);
// Projection array codecs also filter unknown union members on decode; encode known rows directly.
const encodeTurnItemChunk = Schema.encodeEffect(Schema.Array(OrchestrationV2TurnItemJson));
const encodeVisibleRowHeaders = Schema.encodeEffect(
  Schema.Array(
    OrchestrationV2ProjectedTurnItemJson.mapFields(({ item: _item, ...fields }) => fields),
  ),
);
const encodeVisibleRowChunk = Schema.encodeEffect(
  Schema.Array(OrchestrationV2ProjectedTurnItemJson),
);
// Rows are most of a record, and the codec visits every field of each. Rows this app encoded
// skip it; a chunk holding any row not in that form still goes through it.
function readOrDecode<Row>(
  read: (rows: unknown) => ReadonlyArray<Row> | undefined,
  decode: (rows: unknown) => Effect.Effect<ReadonlyArray<Row>, Schema.SchemaError>,
) {
  return (rows: ReadonlyArray<unknown>) => {
    const known = read(rows);
    return known === undefined ? decode(rows) : Effect.succeed(known);
  };
}
const decodeMessageChunk = readOrDecode(
  makeJsonRowReader(OrchestrationV2ThreadProjectionJson.fields.messages),
  Schema.decodeUnknownEffect(OrchestrationV2ThreadProjectionJson.fields.messages),
);
const decodeRunChunk = Schema.decodeUnknownEffect(OrchestrationV2ThreadProjectionJson.fields.runs);
const decodeTurnItemChunk = readOrDecode(
  makeJsonRowReader(Schema.Array(OrchestrationV2TurnItemJson)),
  Schema.decodeUnknownEffect(OrchestrationV2ThreadProjectionJson.fields.turnItems),
);
const decodeVisibleRowChunk = readOrDecode(
  makeJsonRowReader(Schema.Array(OrchestrationV2ProjectedTurnItemJson)),
  Schema.decodeUnknownEffect(OrchestrationV2ThreadProjectionJson.fields.visibleTurnItems),
);

type StoredThread = Pick<
  typeof StoredOrchestrationThreadSnapshot.Type,
  "environmentId" | "threadId" | "snapshot"
>;
type Projection = StoredThread["snapshot"]["projection"];

const ROW_FIELDS = [
  "turnItems",
  "visibleTurnItems",
  "messages",
  "runs",
  "attempts",
  "nodes",
  "providerTurns",
  "checkpoints",
] as const;
type RowField = (typeof ROW_FIELDS)[number];
const rowSlot = (field: RowField) => `\u0000rows:${field}`;

/** Splices each field's row JSON into the envelope, so rows are stringified once, chunk by chunk. */
function fillRowSlots(payload: string, rows: Record<RowField, ReadonlyArray<string>>): string {
  let filled = payload;
  for (const field of ROW_FIELDS) {
    const slot = JSON.stringify([rowSlot(field)]);
    const at = filled.indexOf(slot);
    filled = `${filled.slice(0, at)}[${rows[field].join(",")}]${filled.slice(at + slot.length)}`;
  }
  return filled;
}

type RowCache = WeakMap<object, string>;
interface ThreadRowCaches {
  readonly messages: RowCache;
  readonly runs: RowCache;
  readonly attempts: RowCache;
  readonly nodes: RowCache;
  readonly providerTurns: RowCache;
  readonly checkpoints: RowCache;
  readonly turnItems: RowCache;
  readonly visibleRows: RowCache;
}
const makeThreadRowCaches = (): ThreadRowCaches => ({
  messages: new WeakMap(),
  runs: new WeakMap(),
  attempts: new WeakMap(),
  nodes: new WeakMap(),
  providerTurns: new WeakMap(),
  checkpoints: new WeakMap(),
  turnItems: new WeakMap(),
  visibleRows: new WeakMap(),
});
// Each save keeps only its own rows' JSON, so rows a thread dropped stop holding a copy.
const MAX_ENCODED_THREADS = 4;

/**
 * Reads the cursor from the record's head without decoding it; quotes inside ids are escaped, so
 * the first match is that field. A record with no readable sequence is left for a reader to
 * discard. A restored backup reuses sequences, so those of two `eventLogId`s do not compare.
 */
export function storedThreadIsOlderThan(
  raw: unknown,
  snapshot: Pick<StoredThread["snapshot"], "snapshotSequence" | "eventLogId">,
): boolean {
  if (raw === undefined) return true;
  if (typeof raw !== "string") return false;
  const stored = /"snapshot":\{"snapshotSequence":(\d+)(?:,"eventLogId":"([^"\\]*)")?[,}]/.exec(
    raw,
  );
  if (stored === null) return false;
  const [, sequence, eventLogId] = stored;
  const sameLog =
    eventLogId === undefined ||
    snapshot.eventLogId === undefined ||
    eventLogId === snapshot.eventLogId;
  return !sameLog || Number(sequence) < snapshot.snapshotSequence;
}

/**
 * Thread saves yield while encoding, so they can finish after a later save, a
 * removal, or an environment clear. Those supersede any save still in flight
 * for the thread or environment; only in-flight saves are tracked.
 */
export function makeThreadCacheWriteOrder() {
  const inFlight = new Map<string, { readonly environmentId: string; current: boolean }>();
  const threadKey = (environmentId: string, threadId: string) =>
    `${environmentId}\u0000${threadId}`;
  const supersede = (key: string) => {
    const save = inFlight.get(key);
    if (save === undefined) return;
    save.current = false;
    inFlight.delete(key);
  };
  return {
    save: <A, E, R>(
      environmentId: string,
      threadId: string,
      run: (isLatest: () => boolean) => Effect.Effect<A, E, R>,
    ) =>
      Effect.suspend(() => {
        const key = threadKey(environmentId, threadId);
        supersede(key);
        const save = { environmentId, current: true };
        inFlight.set(key, save);
        return run(() => save.current).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (inFlight.get(key) === save) inFlight.delete(key);
            }),
          ),
        );
      }),
    removeThread: (environmentId: string, threadId: string) => {
      supersede(threadKey(environmentId, threadId));
    },
    clearEnvironment: (environmentId: string) => {
      for (const [key, save] of inFlight) {
        if (save.environmentId === environmentId) supersede(key);
      }
    },
  };
}

/**
 * Rows are immutable and the projection reducer keeps unchanged ones by reference,
 * so each encoder caches the row JSON of the tables every turn adds to and checks
 * the time slice budget before yielding to the host between chunks.
 * Encodes to none once the rows exceed `maxJsonLength`, before the envelope.
 */
export function makeStoredThreadSnapshotEncoder(options: {
  readonly format: "full" | "compact";
  readonly yieldToHost?: Effect.Effect<void>;
  readonly maxJsonLength?: number;
}) {
  const yieldToHost = options.yieldToHost ?? yieldToHostTimer;
  const maxJsonLength = options.maxJsonLength ?? THREAD_CACHE_MAX_JSON_LENGTH;
  const threadCaches = new Map<string, ThreadRowCaches>();

  return Effect.fnUntraced(function* (stored: StoredThread) {
    const threadKey = `${stored.environmentId}\u0000${stored.threadId}`;
    const previous = threadCaches.get(threadKey);
    const caches = makeThreadRowCaches();
    threadCaches.delete(threadKey);
    threadCaches.set(threadKey, caches);
    if (threadCaches.size > MAX_ENCODED_THREADS) {
      threadCaches.delete(threadCaches.keys().next().value!);
    }
    const cached = (kind: keyof ThreadRowCaches, row: object): string | undefined => {
      const current = caches[kind].get(row);
      if (current !== undefined) return current;
      const kept = previous?.[kind].get(row);
      if (kept !== undefined) caches[kind].set(row, kept);
      return kept;
    };
    let hasWorked = false;
    let sliceStartedMs = yield* Clock.currentTimeMillis;
    let length = 0;
    const encodeRows =
      /* Runs once per thread save inside the traced store call; avoid a span per row list. */
      Effect.fnUntraced(function* <Row extends object>(
        rows: ReadonlyArray<Row>,
        kind: keyof ThreadRowCaches,
        encodeChunk: (
          chunk: ReadonlyArray<Row>,
        ) => Effect.Effect<ReadonlyArray<string>, Schema.SchemaError>,
      ) {
        let misses: Array<Row> = [];
        const encodeMisses = Effect.gen(function* () {
          // A host timer per 32 cheap rows can cost more than encoding them; batch within a 2 ms slice.
          if (hasWorked && (yield* Clock.currentTimeMillis) - sliceStartedMs >= WORK_SLICE_MS) {
            yield* yieldToHost;
            sliceStartedMs = yield* Clock.currentTimeMillis;
          }
          hasWorked = true;
          const chunk = yield* encodeChunk(misses);
          chunk.forEach((json, index) => {
            caches[kind].set(misses[index]!, json);
            length += json.length;
          });
          misses = [];
        });
        for (const row of rows) {
          const json = cached(kind, row);
          if (json === undefined) misses.push(row);
          else length += json.length;
          if (misses.length === ROWS_PER_CHUNK) yield* encodeMisses;
          if (length > maxJsonLength) return undefined;
        }
        if (misses.length > 0) yield* encodeMisses;
        if (length > maxJsonLength) return undefined;
        return rows.map((row) => caches[kind].get(row)!);
      });
    const stringify = <A, E>(encode: Effect.Effect<ReadonlyArray<A>, E>) =>
      Effect.map(encode, (rows) => rows.map((row) => JSON.stringify(row)));
    const encodeVisibleRowsChunk = Effect.fnUntraced(function* (
      rows: ReadonlyArray<Projection["visibleTurnItems"][number]>,
    ) {
      // Reuse encoded turnItems only by exact object identity; inherited rows can share IDs.
      const reusedIndices: Array<number> = [];
      const reusedItems: Array<string> = [];
      const reusedHeaders: Array<Omit<Projection["visibleTurnItems"][number], "item">> = [];
      const freshIndices: Array<number> = [];
      const freshRows: Array<Projection["visibleTurnItems"][number]> = [];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const item = cached("turnItems", row.item);
        if (item !== undefined) {
          reusedIndices.push(index);
          reusedItems.push(item);
          reusedHeaders.push(row);
        } else {
          freshIndices.push(index);
          freshRows.push(row);
        }
      }
      const [headers, fresh] = yield* Effect.all([
        reusedHeaders.length === 0
          ? Effect.succeed([])
          : stringify(encodeVisibleRowHeaders(reusedHeaders)),
        freshRows.length === 0 ? Effect.succeed([]) : stringify(encodeVisibleRowChunk(freshRows)),
      ]);
      const combined = new Array<string>(rows.length);
      reusedIndices.forEach((targetIndex, i) => {
        combined[targetIndex] = `${headers[i]!.slice(0, -1)},"item":${reusedItems[i]}}`;
      });
      freshIndices.forEach((targetIndex, i) => {
        combined[targetIndex] = fresh[i]!;
      });
      return combined;
    });
    const encodeProjectionRows =
      /* Runs once per thread save inside the traced store call. */
      Effect.fnUntraced(function* (projection: Projection) {
        const turnItems = yield* encodeRows(projection.turnItems, "turnItems", (chunk) =>
          stringify(encodeTurnItemChunk(chunk)),
        );
        if (turnItems === undefined) return undefined;
        const visibleTurnItems = yield* encodeRows(
          projection.visibleTurnItems,
          "visibleRows",
          encodeVisibleRowsChunk,
        );
        if (visibleTurnItems === undefined) return undefined;
        const messages = yield* encodeRows(projection.messages, "messages", (chunk) =>
          stringify(encodeMessageChunk(chunk)),
        );
        if (messages === undefined) return undefined;
        const runs = yield* encodeRows(projection.runs, "runs", (chunk) =>
          stringify(encodeRunChunk(chunk)),
        );
        if (runs === undefined) return undefined;
        const attempts = yield* encodeRows(projection.attempts, "attempts", (chunk) =>
          stringify(encodeAttemptChunk(chunk)),
        );
        if (attempts === undefined) return undefined;
        const nodes = yield* encodeRows(projection.nodes, "nodes", (chunk) =>
          stringify(encodeNodeChunk(chunk)),
        );
        if (nodes === undefined) return undefined;
        const providerTurns = yield* encodeRows(
          projection.providerTurns,
          "providerTurns",
          (chunk) => stringify(encodeProviderTurnChunk(chunk)),
        );
        if (providerTurns === undefined) return undefined;
        const checkpoints = yield* encodeRows(projection.checkpoints, "checkpoints", (chunk) =>
          stringify(encodeCheckpointChunk(chunk)),
        );
        if (checkpoints === undefined) return undefined;
        if (hasWorked) yield* yieldToHost;
        return {
          turnItems,
          visibleTurnItems,
          messages,
          runs,
          attempts,
          nodes,
          providerTurns,
          checkpoints,
        };
      });
    const slotted = (projection: Projection) => ({
      ...projection,
      turnItems: [rowSlot("turnItems")],
      visibleTurnItems: [rowSlot("visibleTurnItems")],
      messages: [rowSlot("messages")],
      runs: [rowSlot("runs")],
      attempts: [rowSlot("attempts")],
      nodes: [rowSlot("nodes")],
      providerTurns: [rowSlot("providerTurns")],
      checkpoints: [rowSlot("checkpoints")],
    });

    const { snapshot } = stored;
    let payload: string;
    if (options.format === "full") {
      const rows = yield* encodeProjectionRows(snapshot.projection);
      if (rows === undefined) return Option.none<string>();
      const envelope = yield* encodeFullEnvelope({
        ...stored,
        schemaVersion: ORCHESTRATION_THREAD_CACHE_SCHEMA_VERSION,
        snapshot: { ...snapshot, projection: slotted(snapshot.projection) },
      });
      payload = fillRowSlots(envelope, rows);
    } else {
      const compact = omitLocalVisibleTurnItems(snapshot.projection);
      const projection = compact ?? snapshot.projection;
      const rows = yield* encodeProjectionRows(projection);
      if (rows === undefined) return Option.none<string>();
      const envelope = yield* encodeCompactEnvelope({
        ...stored,
        schemaVersion: COMPACT_THREAD_CACHE_SCHEMA_VERSION,
        snapshot: {
          ...snapshot,
          projection: slotted(projection),
          turnItemsOmitLocalVisible: compact !== null,
          turnItemCount: snapshot.projection.turnItems.length,
          visibleTurnItemCount: snapshot.projection.visibleTurnItems.length,
        },
      });
      payload = fillRowSlots(envelope, rows);
    }
    // The rest of the projection is not budgeted row by row; a huge one still stays out.
    return payload.length > maxJsonLength ? Option.none<string>() : Option.some(payload);
  });
}

/** Parses the envelope at once and decodes rows in time slices, so a big thread does not stall the host. */
export const decodeStoredThreadSnapshot = Effect.fn("ThreadCache.decode")(function* (
  raw: string,
  yieldToHost: Effect.Effect<void> = yieldToHostTimer,
) {
  const envelope = yield* decodeRecordEnvelope(yield* decodeJson(raw));
  const decodeRows = yield* makeSlicedRowDecoder(yieldToHost);
  const encoded = envelope.snapshot.projection;
  const decoded = {
    ...encoded,
    turnItems: yield* decodeRows(encoded.turnItems, decodeTurnItemChunk),
    visibleTurnItems: yield* decodeRows(encoded.visibleTurnItems, decodeVisibleRowChunk),
    messages: yield* decodeRows(encoded.messages, decodeMessageChunk),
    runs: yield* decodeRows(encoded.runs, decodeRunChunk),
  };
  const stored = { ...envelope, snapshot: { ...envelope.snapshot, projection: decoded } };
  if (!("turnItemsOmitLocalVisible" in stored.snapshot)) return stored;
  const { turnItemsOmitLocalVisible, turnItemCount, visibleTurnItemCount, ...snapshot } =
    stored.snapshot;
  const { projection } = snapshot;
  const threadId = projection.thread.id;
  let previousPosition = -1;
  const visibleIds = new Set<string>();
  const validRows = projection.visibleTurnItems.every((row) => {
    const identity = `${row.sourceThreadId}\u0000${row.sourceItemId}`;
    const valid =
      row.sourceItemId === row.item.id &&
      (row.sourceThreadId === row.item.threadId ||
        (row.item.type === "fork" &&
          row.item.source.type === "run" &&
          row.sourceThreadId === row.item.source.threadId)) &&
      (row.visibility !== "local" || row.sourceThreadId === threadId) &&
      (row.visibility !== "inherited" || row.sourceThreadId !== threadId) &&
      row.position > previousPosition &&
      !visibleIds.has(identity);
    previousPosition = row.position;
    visibleIds.add(identity);
    return valid;
  });
  const restored = turnItemsOmitLocalVisible
    ? restoreLocalVisibleTurnItems(projection)
    : projection;
  const itemIds = new Set<string>();
  const validItems = restored.turnItems.every((item) => {
    const valid = item.threadId === threadId && !itemIds.has(item.id);
    itemIds.add(item.id);
    return valid;
  });
  if (
    stored.threadId !== threadId ||
    restored.turnItems.length !== turnItemCount ||
    projection.visibleTurnItems.length !== visibleTurnItemCount ||
    !validRows ||
    !validItems ||
    projection.visibleTurnItems.some(
      (row) => row.sourceThreadId === threadId && !itemIds.has(row.sourceItemId),
    )
  ) {
    return yield* new InvalidThreadCache();
  }
  return { ...stored, snapshot: { ...snapshot, projection: restored } };
});
