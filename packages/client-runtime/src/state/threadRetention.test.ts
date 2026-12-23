import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadResumeRetention } from "./threadRetention.ts";

const thread = (rows: number, persisted = true) => ({
  snapshot: {
    persisted,
    state: { data: Option.some({ turnItems: new Array<unknown>(rows).fill(null) }) },
  },
});

function leave(
  retention: ReturnType<typeof makeThreadResumeRetention>,
  threads: Record<string, ReturnType<typeof thread>>,
) {
  for (const [key, value] of Object.entries(threads)) {
    retention.register(key, value);
    retention.activate(key);
  }
  for (const key of Object.keys(threads)) retention.deactivate(key);
}

describe("makeThreadResumeRetention", () => {
  it("keeps the most recently left threads up to the count cap", () => {
    const retention = makeThreadResumeRetention({ maxIdle: 2, maxIdleRows: 1_000 });
    const threads = { a: thread(1), b: thread(1), c: thread(1) };
    leave(retention, threads);
    expect(threads.a.snapshot).toBeUndefined();
    expect(threads.b.snapshot).toBeDefined();
    expect(threads.c.snapshot).toBeDefined();
  });

  it("evicts older threads once the row cap is exceeded, but keeps the newest", () => {
    const retention = makeThreadResumeRetention({ maxIdle: 10, maxIdleRows: 100 });
    const threads = { a: thread(60), b: thread(60), c: thread(500) };
    leave(retention, threads);
    expect(threads.a.snapshot).toBeUndefined();
    expect(threads.b.snapshot).toBeUndefined();
    expect(threads.c.snapshot).toBeDefined();
  });

  it("never touches a mounted thread, and counts it as recent once it leaves", () => {
    const retention = makeThreadResumeRetention({ maxIdle: 1, maxIdleRows: 1_000 });
    const mounted = thread(1);
    const left = thread(1);
    retention.register("mounted", mounted);
    retention.activate("mounted");
    leave(retention, { left });
    expect(mounted.snapshot).toBeDefined();
    expect(left.snapshot).toBeDefined();
    retention.deactivate("mounted");
    expect(left.snapshot).toBeUndefined();
    expect(mounted.snapshot).toBeDefined();
  });

  it("spares unsaved snapshots the count cap but not the row cap", () => {
    const retention = makeThreadResumeRetention({ maxIdle: 1, maxIdleRows: 100 });
    const threads = { big: thread(200, false), a: thread(1, false), b: thread(1), c: thread(1) };
    leave(retention, threads);
    expect(threads.big.snapshot).toBeUndefined();
    expect(threads.a.snapshot).toBeDefined();
    expect(threads.b.snapshot).toBeUndefined();
    expect(threads.c.snapshot).toBeDefined();
    threads.a.snapshot = { ...threads.a.snapshot, persisted: true };
    retention.evict();
    expect(threads.a.snapshot).toBeUndefined();
  });

  it("forgets a thread whose atom was disposed", () => {
    const retention = makeThreadResumeRetention({ maxIdle: 1, maxIdleRows: 1_000 });
    const gone = thread(1);
    const next = thread(1);
    retention.register("gone", gone);
    retention.forget("gone", gone);
    leave(retention, { gone, next });
    expect(next.snapshot).toBeDefined();
  });
});
