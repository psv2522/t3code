import {
  ClientCapabilities,
  Persistence,
  PlatformConnectionSource,
} from "@t3tools/client-runtime/platform";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import { managedRelayAccountChanges, managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import * as Clock from "effect/Clock";
import { translatableDetail } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import Constants from "expo-constants";
import * as Network from "expo-network";
import { AppState, Platform } from "react-native";

import { authClientMetadata } from "../lib/authClientMetadata";
import { isForegroundHandoffActive } from "../lib/foreground-handoff";
import * as Runtime from "../lib/runtime";
import * as MobileStorage from "../persistence/mobile-storage";
import { appAtomRegistry } from "../state/atom-registry";
import * as EnvironmentOwnedDataCleanup from "./environment-owned-data-cleanup";
import {
  ANDROID_BACKGROUND_PAUSE_AFTER_MS,
  mobileApplicationActiveWakeup,
  type MobileApplicationActiveWakeup,
} from "./app-state-wakeups";
import { createMobileNetworkState } from "./network-state";
import {
  isBackgroundWatchActive,
  subscribeBackgroundWatchActive,
  subscribeConnectionNudges,
} from "./background-watch";
import * as ConnectionStorage from "./storage";

const mobileNetworkState = createMobileNetworkState({
  getNetworkState: () => Network.getNetworkStateAsync(),
  addNetworkStateListener: (listener) => Network.addNetworkStateListener(listener),
  addAppStateListener: (listener) => AppState.addEventListener("change", listener),
});

const layerConnectivity = mobileNetworkState.layerConnectivity;
const networkPathChanges = mobileNetworkState.networkPathChanges;

const backgroundWatchNudges = Stream.callback<"network-changed">((queue) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      subscribeConnectionNudges(() => {
        Queue.offerUnsafe(queue, "network-changed");
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  ).pipe(Effect.asVoid),
);

const layerWakeups = Wakeups.layer({
  changes: Stream.mergeAll(
    [
      Stream.callback<MobileApplicationActiveWakeup | "application-background">((queue) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis;
            let backgroundedAtMs = AppState.currentState === "background" ? nowMs : null;
            // Cleared when the watch stops at any point in the background, so a gap reconnects.
            let watchedThroughBackground = false;
            const unsubscribeWatch = subscribeBackgroundWatchActive(() => {
              if (!isBackgroundWatchActive()) watchedThroughBackground = false;
            });
            let pauseTimer: ReturnType<typeof setTimeout> | undefined;
            const cancelPause = () => {
              clearTimeout(pauseTimer);
              pauseTimer = undefined;
            };
            const subscription = AppState.addEventListener("change", (state) => {
              if (state === "background") {
                if (isForegroundHandoffActive()) return;
                backgroundedAtMs = Date.now();
                watchedThroughBackground = isBackgroundWatchActive();
                if (Platform.OS !== "android") return;
                cancelPause();
                pauseTimer = setTimeout(() => {
                  pauseTimer = undefined;
                  if (
                    AppState.currentState === "background" &&
                    !isForegroundHandoffActive() &&
                    !isBackgroundWatchActive()
                  ) {
                    Queue.offerUnsafe(queue, "application-background");
                  }
                }, ANDROID_BACKGROUND_PAUSE_AFTER_MS);
                return;
              }
              if (state === "active") {
                cancelPause();
                const wakeup = mobileApplicationActiveWakeup(
                  backgroundedAtMs,
                  Date.now(),
                  Platform.OS,
                  watchedThroughBackground && isBackgroundWatchActive(),
                );
                if (wakeup !== null) Queue.offerUnsafe(queue, wakeup);
                backgroundedAtMs = null;
              }
            });
            return {
              remove: () => {
                cancelPause();
                unsubscribeWatch();
                subscription.remove();
              },
            };
          }),
          (subscription) => Effect.sync(() => subscription.remove()),
        ).pipe(Effect.asVoid),
      ),
      managedRelayAccountChanges(appAtomRegistry).pipe(
        Stream.map(() => "credentials-changed" as const),
      ),
      networkPathChanges,
      backgroundWatchNudges,
    ],
    { concurrency: "unbounded" },
  ),
});

const layerCapabilities = Layer.effectContext(
  Effect.gen(function* () {
    const storage = yield* MobileStorage.MobileStorage;
    return Context.make(
      ClientCapabilities.CloudSession,
      ClientCapabilities.CloudSession.of({
        identity: Effect.sync(() =>
          Option.fromNullishOr(appAtomRegistry.get(managedRelaySessionAtom)),
        ),
        clerkToken: Effect.gen(function* () {
          const session = appAtomRegistry.get(managedRelaySessionAtom);
          if (session === null) {
            return yield* new ConnectionBlockedError({
              reason: "authentication",
              ...translatableDetail(
                msg`Sign in to ${{ product: "T3 Connect" }} to connect this environment.`,
              ),
            });
          }
          const token = yield* session.readClerkToken().pipe(
            Effect.mapError(
              (error) =>
                new ConnectionTransientError({
                  reason: "network",
                  detail: error.message,
                }),
            ),
          );
          if (token === null) {
            return yield* new ConnectionBlockedError({
              reason: "authentication",
              ...translatableDetail(msg`The ${{ product: "T3 Connect" }} session is unavailable.`),
            });
          }
          return token;
        }),
      }),
    ).pipe(
      Context.add(
        ClientCapabilities.PrimaryEnvironmentAuth,
        ClientCapabilities.PrimaryEnvironmentAuth.of({
          bearerToken: Effect.succeedNone,
        }),
      ),
      Context.add(ClientCapabilities.AnalyticsDevice, {
        id: storage.loadOrCreateAnalyticsDeviceId.pipe(Effect.option),
      }),
      Context.add(
        ClientCapabilities.RelayDeviceIdentity,
        ClientCapabilities.RelayDeviceIdentity.of({
          deviceId: storage.loadOrCreateAgentAwarenessDeviceId.pipe(
            Effect.mapError(
              (cause) =>
                new ConnectionTransientError({
                  reason: "remote-unavailable",
                  ...translatableDetail(
                    msg`Could not load the mobile device identity: ${{ cause: String(cause) }}`,
                  ),
                }),
            ),
            Effect.asSome,
          ),
        }),
      ),
      Context.add(
        ClientCapabilities.ClientPresentation,
        ClientCapabilities.ClientPresentation.of({
          metadata: authClientMetadata(Constants.expoConfig?.version),
        }),
      ),
      Context.add(
        ClientCapabilities.SshEnvironmentGateway,
        ClientCapabilities.SshEnvironmentGateway.of({
          provision: Effect.fn("ClientCapabilities.SshEnvironmentGateway.provision")(() =>
            Effect.fail(
              new ConnectionBlockedError({
                reason: "unsupported",
                ...translatableDetail(
                  msg`${{ feature: "SSH" }} environments are only available in the desktop app.`,
                ),
              }),
            ),
          ),
          prepare: Effect.fn("ClientCapabilities.SshEnvironmentGateway.prepare")(() =>
            Effect.fail(
              new ConnectionBlockedError({
                reason: "unsupported",
                ...translatableDetail(
                  msg`${{ feature: "SSH" }} environments are only available in the desktop app.`,
                ),
              }),
            ),
          ),
          disconnect: Effect.fn("ClientCapabilities.SshEnvironmentGateway.disconnect")(
            () => Effect.void,
          ),
        }),
      ),
    );
  }),
);

const layerPlatformConnectionSource = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({
    registrations: Stream.empty,
  }),
);

const layerProvidedConnectionStorage = ConnectionStorage.layer.pipe(Layer.provide(Runtime.layer));
const layerProvidedCapabilities = layerCapabilities.pipe(Layer.provide(Runtime.layer));

const layerCachePersistencePolicy = Layer.succeed(
  Persistence.CachePersistencePolicy,
  Persistence.CachePersistencePolicy.of({
    interval: "30 seconds",
    flushes: Stream.callback<void>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          AppState.addEventListener("change", (state) => {
            if (state === "background") Queue.offerUnsafe(queue, undefined);
          }),
        ),
        (subscription) => Effect.sync(() => subscription.remove()),
      ).pipe(Effect.asVoid),
    ),
  }),
);

type ConnectionPlatformLayerSource =
  | typeof layerProvidedConnectionStorage
  | typeof Runtime.layer
  | typeof layerConnectivity
  | typeof layerWakeups
  | typeof layerProvidedCapabilities
  | typeof layerPlatformConnectionSource
  | typeof layerCachePersistencePolicy
  | typeof EnvironmentOwnedDataCleanup.layer;

export const layer: Layer.Layer<
  Layer.Success<ConnectionPlatformLayerSource>,
  Layer.Error<ConnectionPlatformLayerSource>,
  Layer.Services<ConnectionPlatformLayerSource>
> = Layer.mergeAll(
  layerProvidedConnectionStorage,
  Runtime.layer,
  layerConnectivity,
  layerWakeups,
  layerProvidedCapabilities,
  layerPlatformConnectionSource,
  layerCachePersistencePolicy,
  EnvironmentOwnedDataCleanup.layer,
);
