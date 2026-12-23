import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const MAX_MEMORY_QUERY_ENTRIES = 400;
// UTF-16 code units: a pull request diff alone can run to megabytes.
const MAX_MEMORY_QUERY_CHARS = 4_000_000;
const MAX_DISK_QUERY_BYTES = 32 * 1024 * 1024;

/** Two independent 32-bit hashes so long JSON query keys map to short, safe filenames. */
export function hashQueryKey(key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = ((h2 << 5) + h2 + code) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

const queryCacheDirectory = (environmentId: EnvironmentId) =>
  `${encodeURIComponent(environmentId)}/queries`;

export const queryCachePath = (environmentId: EnvironmentId, key: string) =>
  `${queryCacheDirectory(environmentId)}/${hashQueryKey(key)}.json`;

const StoredQueryEntry = Schema.Struct({
  key: Schema.String,
  payload: Schema.String,
});
const decodeStoredQueryEntry = Schema.decodeUnknownOption(Schema.fromJsonString(StoredQueryEntry));
const encodeStoredQueryEntry = Schema.encodeSync(Schema.fromJsonString(StoredQueryEntry));

export interface QueryStoreBackend {
  readonly readFile: (path: string) => Promise<string | undefined>;
  readonly writeFile: (path: string, contents: string) => Promise<void>;
  /** Trims a directory to `maxBytes`, removing the least recently written files first. */
  readonly pruneFiles?: (directory: string, maxBytes: number) => Promise<void>;
  readonly waitUntilIdle?: Effect.Effect<void>;
  readonly maxEntries?: number;
  readonly maxChars?: number;
}

/**
 * Memory + disk backing for client-runtime's `EnvironmentQueryStore` (PR lists, details, diffs,
 * stats, activity). Memory hits serve tab switches and back-navigation immediately while disk
 * files survive cold restarts. Each environment's files are trimmed once a session, after its
 * first write, so queries the user stopped opening do not pile up on disk.
 */
export function createEnvironmentQueryStore(backend: QueryStoreBackend) {
  const maxEntries = backend.maxEntries ?? MAX_MEMORY_QUERY_ENTRIES;
  const maxChars = backend.maxChars ?? MAX_MEMORY_QUERY_CHARS;
  const memory = new Map<string, string>();
  let memoryChars = 0;
  const writing = new Map<string, string>();
  const generations = new Map<EnvironmentId, number>();
  const pruned = new Set<EnvironmentId>();

  const cacheKey = (environmentId: EnvironmentId, key: string) => `${environmentId}\0${key}`;
  const forget = (fullKey: string) => {
    const payload = memory.get(fullKey);
    if (payload === undefined) return;
    memory.delete(fullKey);
    memoryChars -= payload.length;
  };
  const remember = (fullKey: string, payload: string) => {
    forget(fullKey);
    if (payload.length > maxChars) return;
    memory.set(fullKey, payload);
    memoryChars += payload.length;
    while (memory.size > maxEntries || memoryChars > maxChars) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      forget(oldest);
    }
  };

  const clearEnvironment = (environmentId: EnvironmentId) => {
    generations.set(environmentId, (generations.get(environmentId) ?? 0) + 1);
    const prefix = `${environmentId}\0`;
    for (const key of memory.keys()) {
      if (key.startsWith(prefix)) forget(key);
    }
    for (const key of writing.keys()) {
      if (key.startsWith(prefix)) writing.delete(key);
    }
  };

  const clearMemory = () => {
    memory.clear();
    memoryChars = 0;
  };

  const pruneOnce = (environmentId: EnvironmentId) => {
    if (backend.pruneFiles === undefined || pruned.has(environmentId)) return Effect.void;
    pruned.add(environmentId);
    const { pruneFiles } = backend;
    return Effect.tryPromise({
      try: () => pruneFiles(queryCacheDirectory(environmentId), MAX_DISK_QUERY_BYTES),
      catch: () => undefined,
    }).pipe(Effect.ignore);
  };

  const store = {
    load: Effect.fn("NitroQueryCache.load")(function* (environmentId: EnvironmentId, key: string) {
      const fullKey = cacheKey(environmentId, key);
      const cached = memory.get(fullKey);
      if (cached !== undefined) {
        remember(fullKey, cached);
        return Option.some(cached);
      }
      const generation = generations.get(environmentId) ?? 0;
      const raw = yield* Effect.tryPromise({
        try: () => backend.readFile(queryCachePath(environmentId, key)),
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (raw === undefined) return Option.none<string>();
      const decoded = decodeStoredQueryEntry(raw);
      if (Option.isNone(decoded) || decoded.value.key !== key) return Option.none<string>();
      if ((generations.get(environmentId) ?? 0) === generation) {
        remember(fullKey, decoded.value.payload);
      }
      return Option.some(decoded.value.payload);
    }),
    save: Effect.fn("NitroQueryCache.save")(function* (
      environmentId: EnvironmentId,
      key: string,
      payload: string,
    ) {
      const fullKey = cacheKey(environmentId, key);
      const generation = generations.get(environmentId) ?? 0;
      remember(fullKey, payload);
      writing.set(fullKey, payload);
      if (backend.waitUntilIdle !== undefined) yield* backend.waitUntilIdle;
      if (
        (generations.get(environmentId) ?? 0) !== generation ||
        writing.get(fullKey) !== payload
      ) {
        return;
      }
      writing.delete(fullKey);
      yield* Effect.tryPromise({
        try: () =>
          backend.writeFile(
            queryCachePath(environmentId, key),
            encodeStoredQueryEntry({ key, payload }),
          ),
        catch: () => undefined,
      }).pipe(Effect.ignore);
      yield* pruneOnce(environmentId);
    }),
  };

  return { store, clearEnvironment, clearMemory };
}
