import * as Context from "effect/Context";
import * as Stream from "effect/Stream";

/** Whether the client is on screen. Subscriptions with `pauseInBackground` close while it is not. */
export class ClientForeground extends Context.Reference<Stream.Stream<boolean>>(
  "@t3tools/client-runtime/rpc/ClientForeground",
  { defaultValue: () => Stream.make(true) },
) {}
