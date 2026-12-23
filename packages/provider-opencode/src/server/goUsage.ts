import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { clampPercent } from "@t3tools/provider-core/server/usageLimits";

export const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

const UsageWindow = Schema.Struct({
  percent: Schema.Finite,
  resetsAt: Schema.DateTimeUtcFromString,
});
export const OpenCodeGoUsageResponse = Schema.Struct({
  usage: Schema.Struct({ rolling: UsageWindow, weekly: UsageWindow, monthly: UsageWindow }),
});

export const openCodeGoUsageWindows = (
  body: typeof OpenCodeGoUsageResponse.Type,
): ServerProviderUsageWindow[] => [
  {
    id: "go_rolling",
    kind: "session",
    label: "Go session",
    windowDurationMins: 5 * 60,
    usedPercent: clampPercent(body.usage.rolling.percent),
    resetsAt: DateTime.formatIso(body.usage.rolling.resetsAt),
  },
  {
    id: "go_weekly",
    kind: "weekly",
    label: "Go weekly",
    windowDurationMins: 7 * 24 * 60,
    usedPercent: clampPercent(body.usage.weekly.percent),
    resetsAt: DateTime.formatIso(body.usage.weekly.resetsAt),
  },
  {
    id: "go_monthly",
    kind: "monthly",
    label: "Go monthly",
    usedPercent: clampPercent(body.usage.monthly.percent),
    resetsAt: DateTime.formatIso(body.usage.monthly.resetsAt),
  },
];
