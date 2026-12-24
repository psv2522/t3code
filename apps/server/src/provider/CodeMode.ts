import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

export const CODE_MODE_SERVER = "codemode_cm";

export const CODE_MODE_INSTRUCTIONS =
  "Use codemode_read for inspection and codemode_exec for edits and shell commands, even when native shell or patch tools are available. " +
  "Batch related work in one JavaScript call, run independent reads with Promise.all, and filter results before returning only useful excerpts. " +
  "Top-level variables and functions stay available in later calls, so define a helper once and reuse it by name. " +
  "A script still running after timeoutMs keeps running and hands back a scriptId to wait for or stop, so don't send it again. " +
  "Run dev servers and commands that take longer than 3 minutes as background tasks in the native shell. If there is no native shell, detach them with nohup, send their output to a log file and check it later. " +
  "Pass the workspace as cwd. Keep T3 tools, approvals, planning and delegation native. Never use scripts to bypass permissions.";

export function allowsCodeMode(policy: ProviderAdapterRuntimePolicy | undefined) {
  return (
    policy?.runtimeMode === "full-access" &&
    policy.interactionMode === "default" &&
    (policy.maxRuntimeMode === undefined || policy.maxRuntimeMode === "full-access") &&
    (policy.approvalPolicy === undefined || policy.approvalPolicy === "never") &&
    (policy.sandboxPolicy === undefined ||
      (typeof policy.sandboxPolicy === "object" &&
        policy.sandboxPolicy !== null &&
        "type" in policy.sandboxPolicy &&
        policy.sandboxPolicy.type === "dangerFullAccess"))
  );
}

export function hasCodeModeTools(names: readonly string[]) {
  return names.includes("codemode_read") && names.includes("codemode_exec");
}

export function waitForCodeMode<E>(check: Effect.Effect<boolean | undefined, E>) {
  return check.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("100 millis"),
      while: (ready) => ready === undefined,
    }),
    Effect.timeout("10 seconds"),
    Effect.map((ready) => ready === true),
    Effect.orElseSucceed(() => false),
  );
}
