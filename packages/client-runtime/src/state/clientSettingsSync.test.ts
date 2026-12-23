import { DEFAULT_CLIENT_SETTINGS, type SyncedClientSettings } from "@t3tools/contracts/settings";
import { mergeSyncedClientSettings } from "@t3tools/shared/syncedClientSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  adoptClientSettingsEntries,
  type ClientSettingsSyncTarget,
  createClientSettingsSyncer,
  type LocalClientSettings,
  planClientSettingsSync,
  stampClientSettingsChanges,
  type SyncedClientSettingValues,
} from "./clientSettingsSync.ts";

const environment = (
  settings: SyncedClientSettings | undefined,
  writable = true,
  environmentId = "a",
  inFlight?: SyncedClientSettings,
) => ({ environmentId, settings, writable, inFlight });
const plan = (input: Partial<Parameters<typeof planClientSettingsSync>[0]>) =>
  planClientSettingsSync({
    values: DEFAULT_CLIENT_SETTINGS,
    timestamps: {},
    defaults: DEFAULT_CLIENT_SETTINGS,
    now: 100,
    environments: [],
    ...input,
  });

describe("client settings replication", () => {
  it("adopts a newer remote entry and pushes a newer local entry", () => {
    const remote = {
      language: { value: "fr", updatedAt: 20 },
      mathRenderingEnabled: { value: false, updatedAt: 1 },
    };
    const result = plan({
      values: { ...DEFAULT_CLIENT_SETTINGS, mathRenderingEnabled: true },
      timestamps: { language: 10, mathRenderingEnabled: 30 },
      environments: [environment(remote)],
    });
    expect(result.adopts).toEqual({ language: remote.language });
    expect(result.pushes).toEqual([
      {
        environmentId: "a",
        syncedClientSettings: { mathRenderingEnabled: { value: true, updatedAt: 30 } },
      },
    ]);

    const adopted = { ...DEFAULT_CLIENT_SETTINGS, language: "fr" };
    const edited = { ...adopted, language: "de" };
    for (const now of [19, 20]) {
      const timestamps = stampClientSettingsChanges(adopted, edited, { language: 20 }, now);
      expect(timestamps.language).toBe(21);
      const next = plan({ values: edited, timestamps, now, environments: [environment(remote)] });
      expect(next.adopts.language).toBeUndefined();
      expect(next.pushes[0]?.syncedClientSettings.language).toEqual({
        value: "de",
        updatedAt: 21,
      });
      expect(stampClientSettingsChanges(edited, adopted, timestamps, now).language).toBe(22);
    }
  });

  it("seeds only customisations absent from every supporting environment", () => {
    const values = { ...DEFAULT_CLIENT_SETTINGS, language: "fr", mathRenderingEnabled: true };
    expect(plan({ values }).seeds).toEqual({});
    expect(plan({ values, environments: [environment(undefined)] }).seeds).toEqual({});
    const result = plan({
      values,
      environments: [
        environment({}),
        environment({ language: { value: "de", updatedAt: 1 } }, true, "b"),
      ],
    });
    expect(result.seeds).toEqual({ mathRenderingEnabled: { value: true, updatedAt: 100 } });
    expect(result.adopts).toEqual({ language: { value: "de", updatedAt: 1 } });
    expect(Object.keys(result.pushes[0]!.syncedClientSettings).sort()).toEqual([
      "language",
      "mathRenderingEnabled",
    ]);
  });

  it("ignores unknown and undecodable entries and compares pushes against raw values", () => {
    const settings = {
      language: { value: { futureLocale: "fr" }, updatedAt: 30 },
      future: { value: false, updatedAt: 40 },
    };
    expect(
      plan({
        values: { ...DEFAULT_CLIENT_SETTINGS, language: "fr" },
        environments: [environment(settings)],
      }),
    ).toEqual({ adopts: {}, seeds: {}, pushes: [] });
    expect(
      plan({ timestamps: { language: 20 }, environments: [environment(settings)] }).pushes,
    ).toEqual([]);
    expect(
      plan({ timestamps: { language: 30 }, environments: [environment(settings)] }).pushes,
    ).toEqual([]);
    const newer = plan({ timestamps: { language: 50 }, environments: [environment(settings)] });
    expect(newer.pushes).toEqual([
      {
        environmentId: "a",
        syncedClientSettings: {
          language: { value: DEFAULT_CLIENT_SETTINGS.language, updatedAt: 50 },
        },
      },
    ]);
  });

  it("adopts from read-only environments and never pushes to read-only or unsupported ones", () => {
    const remote = { language: { value: "fr", updatedAt: 20 } };
    const result = plan({
      timestamps: { mathRenderingEnabled: 5 },
      environments: [environment(remote, false), environment(undefined, true, "old")],
    });
    expect(result.adopts).toEqual(remote);
    expect(result.pushes).toEqual([]);
  });

  it("converges across two environments in either order and reaches a fixpoint", () => {
    const a = { language: { value: "fr", updatedAt: 10 } };
    const b = {
      language: { value: "de", updatedAt: 10 },
      mathRenderingEnabled: { value: true, updatedAt: 20 },
    };
    const targets = [environment(a), environment(b, true, "b")];
    const first = plan({ environments: targets });
    expect(plan({ environments: [...targets].reverse() }).adopts).toEqual(first.adopts);
    const adopted = adoptClientSettingsEntries(
      DEFAULT_CLIENT_SETTINGS,
      {},
      { ...first.adopts, ...first.seeds },
    );
    const second = plan({
      values: { ...DEFAULT_CLIENT_SETTINGS, ...adopted.values },
      timestamps: adopted.timestamps,
      environments: targets.map((target) =>
        environment(
          mergeSyncedClientSettings(
            target.settings!,
            first.pushes.find((push) => push.environmentId === target.environmentId)
              ?.syncedClientSettings ?? {},
          ),
          true,
          target.environmentId,
        ),
      ),
    });
    expect(second).toEqual({ adopts: {}, seeds: {}, pushes: [] });
    expect(first.adopts.language?.value).toBe("fr");
  });

  it("does not resend entries in flight, but sends newer edits and retries after reset", () => {
    const timestamps = { language: 10 };
    const initial = plan({ timestamps, environments: [environment({})] });
    const inFlight = initial.pushes[0]!.syncedClientSettings;
    expect(
      plan({ timestamps, environments: [environment({}, true, "a", inFlight)] }).pushes,
    ).toEqual([]);
    expect(
      plan({ timestamps: { language: 20 }, environments: [environment({}, true, "a", inFlight)] })
        .pushes,
    ).toHaveLength(1);
    expect(plan({ timestamps, environments: [environment({})] }).pushes).toEqual(initial.pushes);
  });
});

interface PushCall {
  readonly environmentId: string;
  readonly entries: SyncedClientSettings;
  readonly signal: AbortSignal;
  readonly settle: (ok: boolean) => void;
}

function harness(initial: Partial<SyncedClientSettingValues> = {}) {
  let status: "disabled" | "loading" | "ready" = "ready";
  let values: SyncedClientSettingValues = { ...DEFAULT_CLIENT_SETTINGS, ...initial };
  let timestamps: Readonly<Record<string, number>> = {};
  const pushes: Array<PushCall> = [];
  const adoptions: Array<{ entries: SyncedClientSettings; finish: () => void }> = [];
  const syncer = createClientSettingsSyncer<string>({
    defaults: DEFAULT_CLIENT_SETTINGS,
    now: () => 100,
    readLocal: (): LocalClientSettings =>
      status === "ready" ? { status, values, timestamps } : { status },
    adoptLocal: (entries) =>
      new Promise<void>((resolve) => {
        adoptions.push({
          entries,
          finish: () => {
            const adopted = adoptClientSettingsEntries(values, timestamps, entries);
            values = { ...values, ...adopted.values };
            timestamps = adopted.timestamps;
            syncer.onLocalChange();
            resolve();
          },
        });
        syncer.onLocalChange();
      }),
    push: (environmentId, entries, signal) =>
      new Promise<boolean>((resolve) => {
        pushes.push({ environmentId, entries, signal, settle: resolve });
      }),
  });
  return {
    syncer,
    pushes,
    adoptions,
    edit(patch: Partial<SyncedClientSettingValues>, at: number) {
      const next = { ...values, ...patch };
      timestamps = stampClientSettingsChanges(values, next, timestamps, at);
      values = next;
      syncer.onLocalChange();
    },
    setStatus(next: typeof status) {
      status = next;
      syncer.onLocalChange();
    },
    get values() {
      return values;
    },
  };
}

const target = (
  settings: SyncedClientSettings,
  overrides: Partial<ClientSettingsSyncTarget<string>> = {},
): ClientSettingsSyncTarget<string> => ({
  environmentId: "a",
  generation: 1,
  settings,
  writable: true,
  ...overrides,
});

describe("createClientSettingsSyncer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("adopts a remote winner once and does not echo it back", async () => {
    const h = harness();
    const remote = { language: { value: "fr", updatedAt: 20 } };
    h.syncer.onTargetsChange([target(remote)]);
    expect(h.adoptions.map((adoption) => adoption.entries)).toEqual([remote]);
    h.adoptions[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.adoptions).toHaveLength(1);
    expect(h.values.language).toBe("fr");
    expect(h.pushes).toEqual([]);
  });

  it("sends only newer edits while an earlier push is in flight", async () => {
    const h = harness();
    h.syncer.onTargetsChange([target({})]);
    h.edit({ language: "fr" }, 10);
    h.edit({ mathRenderingEnabled: true }, 11);
    h.edit({ language: "de" }, 12);
    expect(h.pushes.map((push) => push.entries)).toEqual([
      { language: { value: "fr", updatedAt: 10 } },
      { mathRenderingEnabled: { value: true, updatedAt: 11 } },
      { language: { value: "de", updatedAt: 12 } },
    ]);
    h.syncer.onLocalChange();
    expect(h.pushes).toHaveLength(3);
    for (const push of h.pushes) push.settle(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.pushes).toHaveLength(3);
  });

  it("retries a failed push with capped backoff until it lands", async () => {
    const h = harness();
    h.syncer.onTargetsChange([target({})]);
    h.edit({ language: "fr" }, 10);
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const calls = h.pushes.length;
      h.pushes.at(-1)!.settle(false);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(h.pushes).toHaveLength(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.pushes).toHaveLength(calls + 1);
    }
    h.pushes.at(-1)!.settle(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(new Set(h.pushes.map((push) => push.entries.language?.value))).toEqual(new Set(["fr"]));
  });

  it("aborts a push when its target disappears and stops retrying", async () => {
    const h = harness();
    h.syncer.onTargetsChange([target({}), target({}, { environmentId: "b" })]);
    h.edit({ language: "fr" }, 10);
    const [a, b] = h.pushes;
    h.syncer.onTargetsChange([target({}, { environmentId: "b" })]);
    expect(a!.signal.aborted).toBe(true);
    expect(b!.signal.aborted).toBe(false);
    a!.settle(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.pushes.filter((push) => push.environmentId === "a")).toHaveLength(1);
  });

  it("aborts a push from a stale generation and resends on the new one", () => {
    const h = harness();
    h.syncer.onTargetsChange([target({})]);
    h.edit({ language: "fr" }, 10);
    h.syncer.onTargetsChange([target({}, { generation: 2 })]);
    expect(h.pushes[0]!.signal.aborted).toBe(true);
    expect(h.pushes).toHaveLength(2);
    expect(h.pushes[1]!.entries).toEqual(h.pushes[0]!.entries);
    expect(h.pushes[1]!.signal.aborted).toBe(false);
  });

  it("aborts pushes when the target turns read-only or sync is disabled", () => {
    const h = harness();
    h.syncer.onTargetsChange([target({}), target({}, { environmentId: "b" })]);
    h.edit({ language: "fr" }, 10);
    h.syncer.onTargetsChange([target({}), target({}, { environmentId: "b", writable: false })]);
    expect(h.pushes.map((push) => push.signal.aborted)).toEqual([false, true]);
    h.setStatus("disabled");
    expect(h.pushes.map((push) => push.signal.aborted)).toEqual([true, true]);
  });

  it("keeps in-flight pushes but waits to plan while local settings load", () => {
    const h = harness();
    h.syncer.onTargetsChange([target({})]);
    h.edit({ language: "fr" }, 10);
    h.setStatus("loading");
    h.syncer.onTargetsChange([target({ mathRenderingEnabled: { value: true, updatedAt: 5 } })]);
    expect(h.pushes[0]!.signal.aborted).toBe(false);
    expect(h.adoptions).toEqual([]);
    h.setStatus("ready");
    expect(h.adoptions).toHaveLength(1);
  });

  it("does not plan again while adopting, then pushes edits made meanwhile", async () => {
    const h = harness();
    h.syncer.onTargetsChange([target({ language: { value: "fr", updatedAt: 20 } })]);
    h.edit({ mathRenderingEnabled: true }, 30);
    expect(h.adoptions).toHaveLength(1);
    expect(h.pushes).toEqual([]);
    h.adoptions[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.adoptions).toHaveLength(1);
    expect(h.pushes.map((push) => push.entries)).toEqual([
      { mathRenderingEnabled: { value: true, updatedAt: 30 } },
    ]);
  });

  it("dispose aborts in-flight pushes and ignores later changes", async () => {
    const h = harness();
    h.syncer.onTargetsChange([target({})]);
    h.edit({ language: "fr" }, 10);
    h.syncer.dispose();
    expect(h.pushes[0]!.signal.aborted).toBe(true);
    h.pushes[0]!.settle(false);
    h.edit({ language: "de" }, 20);
    h.syncer.onTargetsChange([target({ toolCallVisibility: { value: "hideAll", updatedAt: 5 } })]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.pushes).toHaveLength(1);
    expect(h.adoptions).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
