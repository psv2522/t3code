import gt from "@generaltranslation/compiler";

/**
 * Hashes each message at build time, which Hermes is slow to do on a phone. App plugins run
 * before NitroUI's React Compiler, which GT's compiler must precede.
 */
export default function gtMessages(context: { readonly mode: string }) {
  if (context.mode === "development") return null;
  return gt.rolldown({ precomputeMessages: true, logLevel: "error" });
}
