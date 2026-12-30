import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createMcpClientEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    listServers: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-servers",
      tag: WS_METHODS.mcpClientListServers,
    }),
    listResources: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-resources",
      tag: WS_METHODS.mcpClientListResources,
    }),
    readResource: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:read-resource",
      tag: WS_METHODS.mcpClientReadResource,
    }),
    subscribeResource: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:subscribe-resource",
      tag: WS_METHODS.mcpClientSubscribeResource,
    }),
    unsubscribeResource: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:unsubscribe-resource",
      tag: WS_METHODS.mcpClientUnsubscribeResource,
    }),
    listResourceUpdates: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-resource-updates",
      tag: WS_METHODS.mcpClientListResourceUpdates,
    }),
    listPrompts: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-prompts",
      tag: WS_METHODS.mcpClientListPrompts,
    }),
    getPrompt: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:get-prompt",
      tag: WS_METHODS.mcpClientGetPrompt,
    }),
    complete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:complete",
      tag: WS_METHODS.mcpClientComplete,
    }),
    listTasks: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-tasks",
      tag: WS_METHODS.mcpClientListTasks,
    }),
    getTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:get-task",
      tag: WS_METHODS.mcpClientGetTask,
    }),
    updateTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:update-task",
      tag: WS_METHODS.mcpClientUpdateTask,
    }),
    cancelTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:cancel-task",
      tag: WS_METHODS.mcpClientCancelTask,
    }),
    listSkills: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-skills",
      tag: WS_METHODS.mcpClientListSkills,
    }),
    getSkill: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:get-skill",
      tag: WS_METHODS.mcpClientGetSkill,
    }),
    listEvents: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-events",
      tag: WS_METHODS.mcpClientListEvents,
    }),
    pollEvents: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:poll-events",
      tag: WS_METHODS.mcpClientPollEvents,
    }),
    getRoots: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:get-roots",
      tag: WS_METHODS.mcpClientGetRoots,
    }),
    setRoots: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:set-roots",
      tag: WS_METHODS.mcpClientSetRoots,
    }),
    setLogLevel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:set-log-level",
      tag: WS_METHODS.mcpClientSetLogLevel,
    }),
    listLogs: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-logs",
      tag: WS_METHODS.mcpClientListLogs,
    }),
    clearLogs: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:clear-logs",
      tag: WS_METHODS.mcpClientClearLogs,
    }),
    listSamplingRequests: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:list-sampling-requests",
      tag: WS_METHODS.mcpClientListSamplingRequests,
    }),
    respondSamplingRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-client:respond-sampling-request",
      tag: WS_METHODS.mcpClientRespondSamplingRequest,
    }),
  };
}
