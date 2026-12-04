import { AuthProvidersManageScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "providers",
  Effect.fnUntraced(function* (handlers) {
    const maintenance = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;

    return handlers.handle(
      "update",
      Effect.fn("environment.providers.update")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.name);
        yield* requireEnvironmentScope(AuthProvidersManageScope);
        return yield* maintenance.updateProvider(args.payload).pipe(traceLocalHandlerWork);
      }),
    );
  }),
);
