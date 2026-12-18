import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { Connection } from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import {
  BoundedThreadSnapshotLoader,
  InlineWorkItemLimit,
  MountedThreadRowLimit,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import { ClientForeground } from "@t3tools/client-runtime/rpc";
import { Platform } from "react-native";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import type { FoundationHotModule } from "../lib/foundation-fast-refresh";
import { hotSwappableAtomRuntime } from "../lib/hot-swappable-atom-runtime";
import * as Runtime from "../lib/runtime";
import { appAtomRegistry } from "../state/atom-registry";
import * as BackgroundActivity from "./background-activity";
import { clientForegroundChanges } from "./client-foreground";
import * as ConnectionPlatform from "./platform";

declare const module: { readonly hot?: FoundationHotModule } | undefined;

const layerProvidedConnectionPlatform = ConnectionPlatform.layer.pipe(Layer.provide(Runtime.layer));

const MOBILE_INLINE_WORK_ITEM_LIMIT = 40;
const MOBILE_MOUNTED_THREAD_ROW_LIMIT = 600;

const layerSnapshotLoader = Layer.mergeAll(
  PullRequestDiffLoader.layer,
  BoundedThreadSnapshotLoader.layer,
  ShellSnapshotLoader.layer,
  ThreadHistoryController.layer,
  Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.succeed(InlineWorkItemLimit, MOBILE_INLINE_WORK_ITEM_LIMIT),
      Layer.succeed(MountedThreadRowLimit, MOBILE_MOUNTED_THREAD_ROW_LIMIT),
    ),
  ),
);

// The sessions' config subscription options; the server config state reuses that subscription.
const serverConfigOptions = {
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
};

const layerClientState = ClientState.layer();

const layerClientForeground = Layer.succeed(ClientForeground, clientForegroundChanges);

type ConnectionLayerSource =
  | typeof layerClientState
  | typeof Connection.layer
  | typeof layerSnapshotLoader
  | typeof Runtime.layer
  | typeof ConnectionPlatform.layer
  | typeof BackgroundActivity.layerObserver
  | typeof BackgroundActivity.layerReporter
  | typeof layerClientForeground;

const layerProvidedClientConnection = layerClientState.pipe(
  Layer.provideMerge(layerSnapshotLoader),
  Layer.provideMerge(
    Connection.layerWithOptions({
      routeOrder: Platform.OS === "android" ? "saved" : "responsive",
      ...serverConfigOptions,
      // Pings go out only after this long without a frame. Above the server's 20 s heartbeat,
      // a live idle socket never pings, so the modem is not woken for uplink every few seconds.
      // A dead socket is noticed after an unanswered ping and 15 s with no frame: within 40 s.
      pingInterval: "25 seconds",
      // Above the server's background heartbeat (45 s proxied, 180 s direct) for the same reason.
      backgroundPingInterval: "55 seconds",
      directBackgroundPingInterval: "195 seconds",
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      Runtime.layer,
      layerProvidedConnectionPlatform,
      BackgroundActivity.layerObserver,
      layerClientForeground,
    ),
  ),
);

const layerConnection = BackgroundActivity.layerReporter.pipe(
  Layer.provideMerge(layerProvidedClientConnection),
);

export const connectionAtomRuntime: Atom.AtomRuntime<
  Layer.Success<ConnectionLayerSource>,
  Layer.Error<ConnectionLayerSource>
> = hotSwappableAtomRuntime({
  id: "t3.mobile.connection-runtime",
  hotModule: typeof module === "undefined" ? undefined : module.hot,
  registry: appAtomRegistry,
  layer: layerConnection,
});
