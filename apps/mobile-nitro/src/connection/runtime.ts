import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { pauseUpdateGroups } from "@t3tools/client-runtime/state/grouped-updates";
import { Connection } from "@t3tools/client-runtime/connection";
import { yieldToHostTimer } from "@t3tools/client-runtime/platform";
import { ClientForeground, layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  InlineWorkItemLimit,
  MountedThreadRowLimit,
  ThreadHistoryController,
  ThreadRetentionLimits,
  ThreadSnapshotDecodeYield,
} from "@t3tools/client-runtime/state/threads";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "nitro-ui-core";

import { RELAY_URL } from "../cloud/config.ts";
import * as Crypto from "../platform/crypto.ts";
import { currentAppState, onAppStateChange } from "../platform/deviceSignals.ts";
import { platformFetch } from "../platform/globals.ts";
import { t3Platform } from "../platform/native.ts";
import { markStartupPhase, startupTraceIsActive } from "../platform/startupTrace.ts";
import * as NitroWebSocket from "../platform/webSocket.ts";
import * as BackgroundActivity from "./backgroundActivity.ts";
import * as ConnectionPlatform from "./platform.ts";
import * as Relay from "./relay.ts";
import * as ConnectionStorage from "./storage.ts";

const tracedConnectionRequests = new Map([
  ["/.well-known/t3/environment", "Environment descriptor"],
  ["/api/auth/session", "Auth session"],
  ["/api/auth/websocket-ticket", "WebSocket ticket"],
  ["/api/auth/websocket-ticket/rpc", "WebSocket ticket"],
  ["/api/orchestration/shell", "HTTP shell snapshot"],
]);

const relayOrigin = new URL(RELAY_URL).origin;
const relayConnectPath = /^\/v1\/environments\/[^/]+\/connect$/;
let tracedRequestCount = 0;

function makePrefetchedResponse(
  url: string,
  prefetched: { readonly status: number; readonly body: string; readonly contentType: string },
): Response {
  const headers = new Headers({ "content-type": prefetched.contentType });
  let used = false;
  const consume = () => {
    if (used) throw new TypeError("Response body has already been consumed.");
    used = true;
  };
  const response = {
    headers,
    ok: prefetched.status >= 200 && prefetched.status < 300,
    status: prefetched.status,
    statusText: "",
    url,
    redirected: false,
    type: "basic" as const,
    get bodyUsed() {
      return used;
    },
    body: null,
    clone: () => {
      if (used) throw new TypeError("Response body has already been consumed.");
      return makePrefetchedResponse(url, prefetched);
    },
    text: async () => {
      consume();
      return prefetched.body;
    },
    json: async () => {
      consume();
      return JSON.parse(prefetched.body) as unknown;
    },
    arrayBuffer: async () => {
      consume();
      const encoded = new TextEncoder().encode(prefetched.body);
      return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
    },
  };
  return response as unknown as Response;
}

const traceStartupFetch: typeof platformFetch = (input, init) => {
  if (!startupTraceIsActive()) return platformFetch(input, init);
  const url = typeof input === "string" || input instanceof URL ? input : input.url;
  const endpoint = URL.parse(url);
  if (endpoint === null) return platformFetch(input, init);
  const path = endpoint.pathname;
  const request =
    endpoint.origin === relayOrigin
      ? path === "/v1/client/dpop-token"
        ? "T3 Connect DPoP token"
        : relayConnectPath.test(path)
          ? "T3 Connect environment route"
          : undefined
      : tracedConnectionRequests.get(path);
  if (request === undefined) return platformFetch(input, init);
  const requestId = ++tracedRequestCount;
  markStartupPhase(`${request} requested #${requestId}`);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const pending = (() => {
    if (request === "Environment descriptor" && method === "GET") {
      const ready = t3Platform().takePrefetchedGetSync(endpoint.href);
      if (ready !== undefined) {
        return Promise.resolve(makePrefetchedResponse(endpoint.href, ready));
      }
      return t3Platform()
        .takePrefetchedGet(endpoint.href)
        .then((prefetched) =>
          prefetched === undefined
            ? platformFetch(input, init)
            : makePrefetchedResponse(endpoint.href, prefetched),
        );
    }
    return platformFetch(input, init);
  })();
  return pending.then(
    (response) => {
      markStartupPhase(`${request} received #${requestId}`);
      if (
        request === "Environment descriptor" ||
        request === "WebSocket ticket" ||
        request === "HTTP shell snapshot"
      ) {
        const readBody = response.arrayBuffer.bind(response);
        response.arrayBuffer = async () => {
          markStartupPhase(`${request} body started #${requestId}`);
          try {
            return await readBody();
          } finally {
            markStartupPhase(`${request} body finished #${requestId}`);
          }
        };
      }
      return response;
    },
    (error: unknown) => {
      markStartupPhase(`${request} failed #${requestId}`);
      throw error;
    },
  );
};

const layerHost = Layer.mergeAll(
  NitroWebSocket.layer,
  layerRemoteHttpClient(traceStartupFetch),
  Crypto.layer,
  ConnectionStorage.layer,
  ConnectionPlatform.layer,
);

// Reconnect warnings repeat for as long as a host is offline; release builds keep errors only.
const layerLogLevel = Layer.succeed(References.MinimumLogLevel, __DEV__ ? "Info" : "Error");

const layerHostWithRelay = Relay.layer.pipe(
  Layer.provideMerge(layerHost),
  Layer.provideMerge(layerLogLevel),
);

export const serverConfigOptions = {
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
} as const;

const MOBILE_INLINE_WORK_ITEM_LIMIT = 40;
const MOBILE_MOUNTED_THREAD_ROW_LIMIT = 600;
// A phone has less memory to spare and reopens fewer threads within the idle TTL.
const MOBILE_THREAD_RETENTION_LIMITS = { maxIdle: 6, maxIdleRows: 6_000 };

// Paused at once: with the screen off, Android JS timers stall, so a grace timer may never fire.
const clientForegroundChanges = Stream.callback<boolean>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      Queue.offerUnsafe(queue, currentAppState() !== "background");
      return onAppStateChange((state) => {
        Queue.offerUnsafe(queue, state !== "background");
      });
    }),
    (remove) => Effect.sync(remove),
  ).pipe(Effect.asVoid),
);

const layerClientForeground = Layer.succeed(ClientForeground, clientForegroundChanges);

const layerSnapshotLoader = Layer.mergeAll(
  ShellSnapshotLoader.layer,
  BoundedThreadSnapshotLoader.layer,
  PullRequestDiffLoader.layer,
  ThreadHistoryController.layer,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.succeed(InlineWorkItemLimit, MOBILE_INLINE_WORK_ITEM_LIMIT),
      Layer.succeed(MountedThreadRowLimit, MOBILE_MOUNTED_THREAD_ROW_LIMIT),
      Layer.succeed(ThreadSnapshotDecodeYield, yieldToHostTimer),
      Layer.succeed(ThreadRetentionLimits, MOBILE_THREAD_RETENTION_LIMITS),
    ),
  ),
);

const layerClientState = ClientState.layer();

// Background-work leases ride on the environment connections, like apps/mobile's.
const layerConnection = layerClientState.pipe(
  Layer.provideMerge(Layer.mergeAll(BackgroundActivity.layerReporter, layerSnapshotLoader)),
  Layer.provideMerge(
    Connection.layerWithOptions({
      ...serverConfigOptions,
      directWebSocketHeaders: true,
      pingInterval: "25 seconds",
      backgroundPingInterval: "55 seconds",
      directBackgroundPingInterval: "195 seconds",
      // The default 15 s leaves a ping 5 s for its reply, too short on a weak mobile signal.
      pingTimeout: "20 seconds",
      onInitialConfig: () => markStartupPhase("Initial server config decoded"),
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(layerHostWithRelay, BackgroundActivity.layerObserver, layerClientForeground),
  ),
);

if (Platform.OS === "android") {
  // Android stops JS timers in the background, where a queued message still waits to be sent.
  pauseUpdateGroups(currentAppState() === "background");
  onAppStateChange((state) => pauseUpdateGroups(state === "background"));
}

export const connectionAtomRuntime = Atom.runtime(layerConnection);

/** The relay client alone, for account queries (T3 Connect's registered servers). */
export const relayAtomRuntime = Atom.runtime(layerHostWithRelay.pipe(Layer.orDie));
