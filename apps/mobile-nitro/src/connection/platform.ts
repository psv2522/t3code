import {
  ConnectionBlockedError,
  ConnectionTransientError,
  Connectivity,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities, PlatformConnectionSource } from "@t3tools/client-runtime/platform";
import { managedRelayAccountChanges, managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import type { NetworkPath } from "app-t3platform";

import { m as mNow } from "../i18n/messages.ts";
import {
  currentAppState,
  currentNetworkPath,
  onAppStateChange,
  onNetworkPathChange,
} from "../platform/deviceSignals.ts";
import { appAtomRegistry } from "../state/registry.ts";
import { backgroundWatch } from "./backgroundWatch.ts";
import type { BackgroundWatchWakeup } from "./backgroundWatch.logic.ts";
import * as EnvironmentCache from "./cache.ts";
import * as EnvironmentOwnedData from "./environmentOwnedData.ts";

const unsupported = (feature: string) =>
  new ConnectionBlockedError({
    reason: "unsupported",
    detail: `${feature} environments are only available in the desktop app.`,
  });

const CLERK_TOKEN_TIMEOUT = "15 seconds";

const networkStatus = (path: NetworkPath) =>
  path.status === "online" || path.status === "offline" ? path.status : "unknown";

const layerConnectivity = Connectivity.layer({
  status: Effect.sync(() => networkStatus(currentNetworkPath())),
  changes: Stream.callback((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const offer = () => Queue.offerUnsafe(queue, networkStatus(currentNetworkPath()));
        const stopNetwork = onNetworkPathChange(offer);
        const stopAppState = onAppStateChange((state) => {
          if (state === "active") offer();
        });
        return () => {
          stopNetwork();
          stopAppState();
        };
      }),
      (stop) => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  ),
});

const holdPathWakeups = () => currentAppState() === "background" && !backgroundWatch.isActive();
const pathKey = (path: NetworkPath) => `${path.kind}:${path.network}`;

/** Wake on network moves too; online/offline alone misses Wi-Fi to cellular or to other Wi-Fi. */
const networkPathChanges = Stream.callback<"network-changed">((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const initial = currentNetworkPath();
      let previousKey: string | undefined =
        initial.status === "online" ? pathKey(initial) : undefined;
      let heldKey: string | undefined;
      let stopForeground: (() => void) | null = null;
      const releaseForeground = () => {
        stopForeground?.();
        stopForeground = null;
      };
      const advance = (key: string) => {
        if (previousKey !== undefined && key !== previousKey) {
          Queue.offerUnsafe(queue, "network-changed");
        }
        previousKey = key;
      };
      const stopNetwork = onNetworkPathChange((path) => {
        if (path.status !== "online") return;
        // Only the watch service keeps sockets alive in the background; otherwise a path move can wait.
        if (holdPathWakeups()) {
          heldKey = pathKey(path);
          stopForeground ??= onAppStateChange((state) => {
            if (state === "background") return;
            releaseForeground();
            const moved = heldKey;
            heldKey = undefined;
            if (moved !== undefined) advance(moved);
          });
          return;
        }
        if (state !== "active") return;
        const wakeup = resolveNitroApplicationActiveWakeup({
          nativeBackgroundDurationMs: lastBackgroundDurationMs(),
          fallbackBackgroundedAtMs: backgroundedAtMs,
          nowMs: Date.now(),
          launchedAtMs,
        });
        backgroundedAtMs = null;
        launchedAtMs = null;
        if (wakeup !== null) Queue.offerUnsafe(queue, wakeup);
      });
      return () => {
        releaseForeground();
        stopNetwork();
      };
    }),
    (stop) => Effect.sync(stop),
  ).pipe(Effect.asVoid),
);

const layerWakeups = Wakeups.layer({
  changes: Stream.mergeAll(
    [
      Stream.callback<BackgroundWatchWakeup>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            backgroundWatch.subscribeWakeups((wakeup) => {
              Queue.offerUnsafe(queue, wakeup);
            }),
          ),
          (stop) => Effect.sync(stop),
        ).pipe(Effect.asVoid),
      ),
      networkPathChanges,
      managedRelayAccountChanges(appAtomRegistry).pipe(
        Stream.map(() => "credentials-changed" as const),
      ),
    ],
    { concurrency: "unbounded" },
  ),
});

const layerCapabilities = Layer.succeedContext(
  Context.make(
    ClientCapabilities.CloudSession,
    ClientCapabilities.CloudSession.of({
      // Authorization compares sessions by reference, so this must return the atom's own object.
      identity: Effect.sync(() =>
        Option.fromNullishOr(appAtomRegistry.get(managedRelaySessionAtom)),
      ),
      clerkToken: Effect.gen(function* () {
        const session = appAtomRegistry.get(managedRelaySessionAtom);
        if (session === null) {
          return yield* new ConnectionBlockedError({
            reason: "authentication",
            detail: mNow(msg`Sign in to ${{ product: "T3 Connect" }} to connect this environment.`),
          });
        }
        const token = yield* session.readClerkToken().pipe(
          Effect.mapError(
            (error) => new ConnectionTransientError({ reason: "network", detail: error.message }),
          ),
          Effect.timeoutOrElse({
            duration: CLERK_TOKEN_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new ConnectionTransientError({
                  reason: "timeout",
                  detail: mNow(msg`The ${{ product: "T3 Connect" }} session is unavailable.`),
                }),
              ),
          }),
        );
        if (token === null) {
          return yield* new ConnectionBlockedError({
            reason: "authentication",
            detail: mNow(msg`The ${{ product: "T3 Connect" }} session is unavailable.`),
          });
        }
        return token;
      }),
    }),
  ).pipe(
    Context.add(
      ClientCapabilities.PrimaryEnvironmentAuth,
      ClientCapabilities.PrimaryEnvironmentAuth.of({ bearerToken: Effect.succeedNone }),
    ),
    Context.add(ClientCapabilities.AnalyticsDevice, { id: Effect.succeedNone }),
    Context.add(
      ClientCapabilities.RelayDeviceIdentity,
      ClientCapabilities.RelayDeviceIdentity.of({ deviceId: Effect.succeedNone }),
    ),
    Context.add(
      ClientCapabilities.ClientPresentation,
      ClientCapabilities.ClientPresentation.of({
        metadata: {
          // oxlint-disable-next-line t3code/no-untranslated-copy -- product name, stored by the server
          label: "T3 Code Nitro",
          deviceType: "mobile",
          os: Platform.OS === "android" ? "Android" : "iOS",
          surface: "mobile",
        },
      }),
    ),
    Context.add(
      ClientCapabilities.SshEnvironmentGateway,
      ClientCapabilities.SshEnvironmentGateway.of({
        provision: Effect.fn("ClientCapabilities.SshEnvironmentGateway.provision")(() =>
          Effect.fail(unsupported("SSH")),
        ),
        prepare: Effect.fn("ClientCapabilities.SshEnvironmentGateway.prepare")(() =>
          Effect.fail(unsupported("SSH")),
        ),
        disconnect: Effect.fn("ClientCapabilities.SshEnvironmentGateway.disconnect")(
          () => Effect.void,
        ),
      }),
    ),
  ),
);

const layerPlatformConnectionSource = Layer.succeed(
  PlatformConnectionSource.PlatformConnectionSource,
  PlatformConnectionSource.PlatformConnectionSource.of({ registrations: Stream.empty }),
);

export const layer = Layer.mergeAll(
  layerConnectivity,
  layerWakeups,
  layerCapabilities,
  layerPlatformConnectionSource,
  EnvironmentCache.layer,
  EnvironmentCache.queryStoreLayer,
  EnvironmentOwnedData.layer,
);
