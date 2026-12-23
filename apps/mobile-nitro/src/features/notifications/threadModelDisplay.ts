import {
  buildTraitsTriggerDisplay,
  getPromptControlledTraits,
} from "@t3tools/client-runtime/model-traits";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";

import {
  buildModelOptions,
  findModelOption,
  optionDescriptors,
} from "../modelPicker/modelOptions.ts";

export interface ThreadModelDisplay {
  readonly label: string;
}

export type ThreadModelResolver = (thread: OrchestrationV2ThreadShell) => ThreadModelDisplay | null;

function makeResolver(config: ServerConfig): ThreadModelResolver {
  const cache = new Map<string, ThreadModelDisplay | null>();
  return (thread) => {
    const selection = thread.modelSelection;
    const key = JSON.stringify([thread.projectId, selection]);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const options = buildModelOptions(config, selection, thread.projectId);
    const option = findModelOption(config, options, selection);
    let display: ThreadModelDisplay | null = null;
    if (option) {
      const descriptors = optionDescriptors(option, selection);
      const promptTraits = getPromptControlledTraits(descriptors, "");
      const traits = buildTraitsTriggerDisplay({
        descriptors,
        primarySelectDescriptorId: promptTraits.primarySelectDescriptor?.id ?? null,
        ultrathinkPromptControlled: promptTraits.ultrathinkPromptControlled,
        modelSelection: selection,
      }).label;
      display = {
        label: [option.shortName || option.label, traits].filter(Boolean).join(" "),
      };
    }
    cache.set(key, display);
    return display;
  };
}

const resolvers = new WeakMap<ServerConfig, ThreadModelResolver>();

/** One resolver per config object, so unchanged threads keep a stable memo key. */
export function threadModelResolverFor(config: ServerConfig): ThreadModelResolver {
  let resolver = resolvers.get(config);
  if (!resolver) {
    resolver = makeResolver(config);
    resolvers.set(config, resolver);
  }
  return resolver;
}
