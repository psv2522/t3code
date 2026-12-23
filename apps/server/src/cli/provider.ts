import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as RunningServer from "./runningServer.ts";

const UPDATE_TIMEOUT = Duration.minutes(10);
const decodeDriverKind = Schema.decodeEffect(ProviderDriverKind);
const decodeInstanceId = Schema.decodeEffect(ProviderInstanceId);

export class ProviderServerNotRunningError extends Schema.TaggedError<ProviderServerNotRunningError>()(
  "ProviderServerNotRunningError",
  {},
) {
  override get message(): string {
    return "T3 Code is not running. Start it, then run this again.";
  }
}

export class ProviderUpdateFailedError extends Schema.TaggedError<ProviderUpdateFailedError>()(
  "ProviderUpdateFailedError",
  { instanceId: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `${this.instanceId}: ${this.detail}`;
  }
}

const providerUpdateCommand = Command.make("update", {
  ...projectLocationFlags,
  provider: Argument.String("provider").pipe(
    Argument.withDescription("Provider to update, for example antigravity, claude or codex."),
  ),
  instance: Flag.String("instance").pipe(
    Flag.withDescription("Provider instance to update. Defaults to the provider's own instance."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Update a provider's installation through the running server, like Update in provider settings.",
  ),
  Command.withHandler(
    Effect.fn("provider.update")(function* (flags) {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const provider = yield* decodeDriverKind(flags.provider);
      const instanceId = Option.isSome(flags.instance)
        ? yield* decodeInstanceId(flags.instance.value)
        : defaultInstanceIdForDriver(provider);

      yield* Effect.gen(function* () {
        const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
        if (Option.isNone(running)) return yield* new ProviderServerNotRunningError();
        const { providers } = yield* RunningServer.serverClient(running.value.origin, [
          AuthProvidersManageScope,
        ]).pipe(
          Effect.flatMap((client) =>
            client.providers.update({ headers: {}, payload: { provider, instanceId } }),
          ),
          Effect.timeout(UPDATE_TIMEOUT),
          Effect.scoped,
        );
        const updated = providers.find((candidate) => candidate.instanceId === instanceId);
        const state = updated?.updateState;
        if (state?.status === "failed") {
          return yield* new ProviderUpdateFailedError({
            instanceId,
            detail: state.message ?? "Update failed.",
          });
        }
        const version = updated?.installedVersion ?? updated?.version;
        yield* Console.log(
          `${instanceId}: ${state?.message ?? "Updated."}${version ? ` (${version})` : ""}`,
        );
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provideMerge(FetchHttpClient.layer),
            Layer.provideMerge(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
          ),
        ),
      );
    }),
  ),
);

export const providerCommand = Command.make("provider").pipe(
  Command.withDescription("Manage provider installations on the running server."),
  Command.withSubcommands([providerUpdateCommand]),
);
