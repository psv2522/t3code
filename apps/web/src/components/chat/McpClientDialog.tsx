import {
  MCP_LOG_LEVELS,
  type McpInspectorTab,
  expandUriTemplate,
  extractUriTemplateParams,
  formatMcpPromptMessages,
  formatMcpResourceContents,
  formatMcpSkillContent,
  formatSamplingRequestPreview,
} from "@t3tools/client-runtime/mcp-client-helpers";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  McpEventTypeEntry,
  McpLogEntry,
  McpLogLevel,
  McpPromptEntry,
  McpResourceEntry,
  McpResourceNotificationEntry,
  McpResourceTemplateEntry,
  McpRootEntry,
  McpSamplingRequestEntry,
  McpServerCapabilitiesSummary,
  McpSkillEntry,
  McpTaskEntry,
} from "@t3tools/contracts/mcpClient";
import { T, Var, useGT } from "gt-react";
import { RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { mcpClientEnvironment } from "~/state/mcpClient";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

function commandError(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const err = squashAtomCommandFailure(result);
  return err instanceof Error ? err.message : String(err);
}

export function McpClientDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly onInsertText: (text: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { environmentId, projectId, onInsertText, onClose } = props;

  const listServersCmd = useAtomCommand(mcpClientEnvironment.listServers, { reportFailure: false });
  const listPromptsCmd = useAtomCommand(mcpClientEnvironment.listPrompts, { reportFailure: false });
  const getPromptCmd = useAtomCommand(mcpClientEnvironment.getPrompt, { reportFailure: false });
  const completeCmd = useAtomCommand(mcpClientEnvironment.complete, { reportFailure: false });
  const listResourcesCmd = useAtomCommand(mcpClientEnvironment.listResources, {
    reportFailure: false,
  });
  const readResourceCmd = useAtomCommand(mcpClientEnvironment.readResource, {
    reportFailure: false,
  });
  const subscribeResourceCmd = useAtomCommand(mcpClientEnvironment.subscribeResource, {
    reportFailure: false,
  });
  const unsubscribeResourceCmd = useAtomCommand(mcpClientEnvironment.unsubscribeResource, {
    reportFailure: false,
  });
  const listResourceUpdatesCmd = useAtomCommand(mcpClientEnvironment.listResourceUpdates, {
    reportFailure: false,
  });
  const listTasksCmd = useAtomCommand(mcpClientEnvironment.listTasks, { reportFailure: false });
  const updateTaskCmd = useAtomCommand(mcpClientEnvironment.updateTask, { reportFailure: false });
  const cancelTaskCmd = useAtomCommand(mcpClientEnvironment.cancelTask, { reportFailure: false });
  const listSkillsCmd = useAtomCommand(mcpClientEnvironment.listSkills, { reportFailure: false });
  const getSkillCmd = useAtomCommand(mcpClientEnvironment.getSkill, { reportFailure: false });
  const listEventsCmd = useAtomCommand(mcpClientEnvironment.listEvents, { reportFailure: false });
  const pollEventsCmd = useAtomCommand(mcpClientEnvironment.pollEvents, { reportFailure: false });
  const getRootsCmd = useAtomCommand(mcpClientEnvironment.getRoots, { reportFailure: false });
  const setRootsCmd = useAtomCommand(mcpClientEnvironment.setRoots, { reportFailure: false });
  const setLogLevelCmd = useAtomCommand(mcpClientEnvironment.setLogLevel, { reportFailure: false });
  const listLogsCmd = useAtomCommand(mcpClientEnvironment.listLogs, { reportFailure: false });
  const clearLogsCmd = useAtomCommand(mcpClientEnvironment.clearLogs, { reportFailure: false });
  const listSamplingCmd = useAtomCommand(mcpClientEnvironment.listSamplingRequests, {
    reportFailure: false,
  });
  const respondSamplingCmd = useAtomCommand(mcpClientEnvironment.respondSamplingRequest, {
    reportFailure: false,
  });

  const [tab, setTab] = useState<McpInspectorTab>("prompts");
  const [servers, setServers] = useState<ReadonlyArray<McpServerCapabilitiesSummary>>([]);
  const [selectedServer, setSelectedServer] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Prompts
  const [prompts, setPrompts] = useState<ReadonlyArray<McpPromptEntry>>([]);
  const [selectedPrompt, setSelectedPrompt] = useState<McpPromptEntry | null>(null);
  const [promptArgs, setPromptArgs] = useState<Record<string, string>>({});
  const [completions, setCompletions] = useState<ReadonlyArray<string>>([]);

  // Resources
  const [resources, setResources] = useState<ReadonlyArray<McpResourceEntry>>([]);
  const [templates, setTemplates] = useState<ReadonlyArray<McpResourceTemplateEntry>>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<McpResourceTemplateEntry | null>(null);
  const [templateArgs, setTemplateArgs] = useState<Record<string, string>>({});
  const [resourceUpdates, setResourceUpdates] = useState<
    ReadonlyArray<McpResourceNotificationEntry>
  >([]);

  // Tasks
  const [tasks, setTasks] = useState<ReadonlyArray<McpTaskEntry>>([]);
  const [taskResponseJson, setTaskResponseJson] = useState<Record<string, string>>({});

  // Skills
  const [skills, setSkills] = useState<ReadonlyArray<McpSkillEntry>>([]);

  // Events
  const [eventTypes, setEventTypes] = useState<ReadonlyArray<McpEventTypeEntry>>([]);
  const [eventCursors, setEventCursors] = useState<Record<string, string>>({});
  const [polledEvents, setPolledEvents] = useState<ReadonlyArray<unknown>>([]);

  // Roots
  const [roots, setRoots] = useState<ReadonlyArray<McpRootEntry>>([]);
  const [newRootUri, setNewRootUri] = useState("");
  const [newRootName, setNewRootName] = useState("");

  // Sampling
  const [samplingRequests, setSamplingRequests] = useState<ReadonlyArray<McpSamplingRequestEntry>>(
    [],
  );
  const [samplingReply, setSamplingReply] = useState<Record<string, string>>({});

  // Logs
  const [logs, setLogs] = useState<ReadonlyArray<McpLogEntry>>([]);

  const currentServerSummary = servers.find((s) => s.name === selectedServer);

  const loadServers = useStableCallback(async (refresh: boolean = false) => {
    setBusy(true);
    setError(null);
    const res = await listServersCmd({
      environmentId,
      input: { projectId, refresh },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    setServers(res.value.servers);
    if (!selectedServer && res.value.servers[0]) {
      setSelectedServer(res.value.servers[0].name);
    }
  });

  const loadTab = useStableCallback(async (nextTab: McpInspectorTab, serverName: string) => {
    setError(null);
    setStatusMessage(null);
    if (nextTab === "roots") {
      setBusy(true);
      const res = await getRootsCmd({ environmentId, input: undefined });
      setBusy(false);
      if (res._tag === "Success") setRoots(res.value.roots);
      else setError(commandError(res));
      return;
    }
    if (nextTab === "sampling") {
      setBusy(true);
      const res = await listSamplingCmd({ environmentId, input: undefined });
      setBusy(false);
      if (res._tag === "Success") setSamplingRequests(res.value.requests);
      else setError(commandError(res));
      return;
    }
    if (nextTab === "logs") {
      setBusy(true);
      const res = await listLogsCmd({
        environmentId,
        input: serverName ? { server: serverName } : {},
      });
      setBusy(false);
      if (res._tag === "Success") setLogs(res.value.logs);
      else setError(commandError(res));
      return;
    }
    if (!serverName) return;
    setBusy(true);
    if (nextTab === "prompts") {
      const res = await listPromptsCmd({
        environmentId,
        input: { server: serverName, projectId },
      });
      if (res._tag === "Success") setPrompts(res.value.prompts);
      else setError(commandError(res));
    } else if (nextTab === "resources") {
      const [res, updates] = await Promise.all([
        listResourcesCmd({ environmentId, input: { server: serverName, projectId } }),
        listResourceUpdatesCmd({ environmentId, input: undefined }),
      ]);
      if (res._tag === "Success") {
        setResources(res.value.resources);
        setTemplates(res.value.resourceTemplates);
      } else {
        setError(commandError(res));
      }
      if (updates._tag === "Success") setResourceUpdates(updates.value.updates);
    } else if (nextTab === "tasks") {
      const res = await listTasksCmd({
        environmentId,
        input: { server: serverName, projectId },
      });
      if (res._tag === "Success") setTasks(res.value.tasks);
      else setError(commandError(res));
    } else if (nextTab === "skills") {
      const res = await listSkillsCmd({
        environmentId,
        input: { server: serverName, projectId },
      });
      if (res._tag === "Success") setSkills(res.value.skills);
      else setError(commandError(res));
    } else if (nextTab === "events") {
      const res = await listEventsCmd({
        environmentId,
        input: { server: serverName, projectId },
      });
      if (res._tag === "Success") setEventTypes(res.value.events);
      else setError(commandError(res));
    }
    setBusy(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads configured MCP servers when opening the dialog
  useEffect(() => {
    void loadServers(false);
  }, [loadServers]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the active MCP inspector tab when tab or server changes
  useEffect(() => {
    void loadTab(tab, selectedServer);
  }, [tab, selectedServer, loadTab]);

  const handleCompletePromptArg = async (promptName: string, argName: string, value: string) => {
    if (!selectedServer) return;
    const res = await completeCmd({
      environmentId,
      input: {
        server: selectedServer,
        projectId,
        ref: { type: "ref/prompt", name: promptName },
        argument: { name: argName, value },
        context: { arguments: promptArgs },
      },
    });
    if (res._tag === "Success") setCompletions(res.value.values);
    else setError(commandError(res));
  };

  const handleCompleteTemplateArg = async (uriTemplate: string, argName: string, value: string) => {
    if (!selectedServer) return;
    const res = await completeCmd({
      environmentId,
      input: {
        server: selectedServer,
        projectId,
        ref: { type: "ref/resource", uri: uriTemplate },
        argument: { name: argName, value },
        context: { arguments: templateArgs },
      },
    });
    if (res._tag === "Success") setCompletions(res.value.values);
    else setError(commandError(res));
  };

  const handleInsertPrompt = async (prompt: McpPromptEntry) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await getPromptCmd({
      environmentId,
      input: {
        server: selectedServer,
        projectId,
        name: prompt.name,
        arguments: Object.keys(promptArgs).length > 0 ? promptArgs : undefined,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    onInsertText(formatMcpPromptMessages(res.value));
    onClose();
  };

  const handleReadAndInsertResource = async (uri: string) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await readResourceCmd({
      environmentId,
      input: { server: selectedServer, projectId, uri },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    onInsertText(formatMcpResourceContents(selectedServer, uri, res.value));
    onClose();
  };

  const handleToggleSubscribe = async (uri: string, subscribed: boolean) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = subscribed
      ? await unsubscribeResourceCmd({
          environmentId,
          input: { server: selectedServer, projectId, uri },
        })
      : await subscribeResourceCmd({
          environmentId,
          input: { server: selectedServer, projectId, uri },
        });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    await loadServers(false);
    setStatusMessage(subscribed ? gt`Unsubscribed from ${{ uri }}` : gt`Subscribed to ${{ uri }}`);
  };

  const handleInsertSkill = async (skill: McpSkillEntry) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await getSkillCmd({
      environmentId,
      input: { server: selectedServer, projectId, uri: skill.uri },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    onInsertText(formatMcpSkillContent(selectedServer, res.value));
    onClose();
  };

  const handlePollEvent = async (eventName: string) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await pollEventsCmd({
      environmentId,
      input: {
        server: selectedServer,
        projectId,
        event: eventName,
        cursor: eventCursors[eventName],
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    if (res.value.nextCursor) {
      setEventCursors((prev) => ({ ...prev, [eventName]: res.value.nextCursor! }));
    }
    setPolledEvents(res.value.events);
  };

  const handleUpdateTask = async (taskId: string) => {
    if (!selectedServer) return;
    const raw = taskResponseJson[taskId]?.trim() || "{}";
    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(raw) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        setError(gt`Task response must be a JSON object.`);
        return;
      }
      parsed = value as Record<string, unknown>;
    } catch {
      setError(gt`Invalid JSON for task input response.`);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await updateTaskCmd({
      environmentId,
      input: { server: selectedServer, projectId, taskId, inputResponses: parsed },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    await loadTab("tasks", selectedServer);
  };

  const handleCancelTask = async (taskId: string) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await cancelTaskCmd({
      environmentId,
      input: { server: selectedServer, projectId, taskId },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    await loadTab("tasks", selectedServer);
  };

  const handleSaveRoots = async (nextRoots: ReadonlyArray<McpRootEntry>) => {
    setBusy(true);
    setError(null);
    const res = await setRootsCmd({
      environmentId,
      input: { roots: [...nextRoots] },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    setRoots(res.value.roots);
  };

  const handleRespondSampling = async (id: string, approved: boolean) => {
    setBusy(true);
    setError(null);
    const res = await respondSamplingCmd({
      environmentId,
      input: {
        id,
        approved,
        responseText: approved ? samplingReply[id] || "" : undefined,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    await loadTab("sampling", selectedServer);
  };

  const handleSetLogLevel = async (level: McpLogLevel) => {
    if (!selectedServer) return;
    setBusy(true);
    setError(null);
    const res = await setLogLevelCmd({
      environmentId,
      input: { server: selectedServer, projectId, level },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      setError(commandError(res));
      return;
    }
    await loadServers(false);
    setStatusMessage(gt`Log level set to ${{ level }}`);
  };

  const tabs: ReadonlyArray<{ readonly id: McpInspectorTab; readonly label: string }> = [
    { id: "prompts", label: gt`Prompts` },
    { id: "resources", label: gt`Resources` },
    { id: "tasks", label: gt`Tasks` },
    { id: "skills", label: gt`Skills` },
    { id: "events", label: gt`Events` },
    { id: "roots", label: gt`Roots` },
    { id: "sampling", label: gt`Sampling` },
    { id: "logs", label: gt`Logs` },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>MCP Client</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Browse prompts, resources, skills, tasks, events, roots, sampling requests, and logs
              across configured MCP servers.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={gt`MCP server`}
                value={selectedServer}
                onChange={(event) => {
                  setSelectedServer(event.target.value);
                  setSelectedPrompt(null);
                  setSelectedTemplate(null);
                  setCompletions([]);
                }}
                className="h-8 min-w-44 flex-1 rounded-md border border-input bg-background px-2.5 text-sm"
              >
                {servers.length === 0 ? (
                  <option value="">{gt`No MCP servers configured`}</option>
                ) : (
                  servers.map((server) => (
                    <option key={server.name} value={server.name}>
                      {server.name} ({server.transport}
                      {server.protocolVersion ? ` · ${server.protocolVersion}` : ""})
                    </option>
                  ))
                )}
              </select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  void loadServers(true).then(() => loadTab(tab, selectedServer));
                }}
              >
                <RefreshCwIcon className="size-3.5" />
                <T>Refresh</T>
              </Button>
            </div>

            <div className="flex flex-wrap gap-1 border-b border-border pb-2">
              {tabs.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setTab(entry.id);
                    setCompletions([]);
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    tab === entry.id
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>

            {error ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            ) : null}
            {statusMessage ? (
              <div className="rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                {statusMessage}
              </div>
            ) : null}

            <div className="max-h-[52vh] space-y-2 overflow-y-auto pe-1">
              {tab === "prompts" ? (
                <div className="space-y-2">
                  {prompts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No prompts exposed by this server.</T>
                    </p>
                  ) : (
                    prompts.map((prompt) => {
                      const active = selectedPrompt?.name === prompt.name;
                      return (
                        <div key={prompt.name} className="rounded-md border border-border p-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-medium">{prompt.title ?? prompt.name}</p>
                              {prompt.description ? (
                                <p className="text-xs text-muted-foreground">
                                  {prompt.description}
                                </p>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 gap-1.5">
                              {prompt.arguments && prompt.arguments.length > 0 ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => {
                                    setSelectedPrompt(active ? null : prompt);
                                    setPromptArgs({});
                                    setCompletions([]);
                                  }}
                                >
                                  {active ? <T>Hide args</T> : <T>Arguments</T>}
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                size="xs"
                                disabled={busy}
                                onClick={() => void handleInsertPrompt(prompt)}
                              >
                                <T>Insert</T>
                              </Button>
                            </div>
                          </div>
                          {active && prompt.arguments ? (
                            <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
                              {prompt.arguments.map((arg) => (
                                <div key={arg.name} className="flex items-center gap-2">
                                  <Input
                                    size="sm"
                                    placeholder={`${arg.name}${arg.required ? " *" : ""}${arg.description ? `: ${arg.description}` : ""}`}
                                    value={promptArgs[arg.name] ?? ""}
                                    onChange={(event) =>
                                      setPromptArgs((prev) => ({
                                        ...prev,
                                        [arg.name]: event.target.value,
                                      }))
                                    }
                                  />
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() =>
                                      void handleCompletePromptArg(
                                        prompt.name,
                                        arg.name,
                                        promptArgs[arg.name] ?? "",
                                      )
                                    }
                                  >
                                    <T>Complete</T>
                                  </Button>
                                </div>
                              ))}
                              {completions.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {completions.map((suggestion) => (
                                    <button
                                      key={suggestion}
                                      type="button"
                                      className="rounded border border-border bg-muted px-2 py-0.5 text-2xs hover:bg-accent"
                                      onClick={() => {
                                        const firstArg = prompt.arguments?.[0]?.name;
                                        if (firstArg) {
                                          setPromptArgs((prev) => ({
                                            ...prev,
                                            [firstArg]: suggestion,
                                          }));
                                        }
                                      }}
                                    >
                                      {suggestion}
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              ) : null}

              {tab === "resources" ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">
                      <T>Resources</T>
                    </p>
                    {resources.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        <T>No static resources listed.</T>
                      </p>
                    ) : (
                      resources.map((resource) => {
                        const subscribed =
                          currentServerSummary?.subscribedUris.includes(resource.uri) ?? false;
                        return (
                          <div
                            key={resource.uri}
                            className="flex items-start justify-between gap-2 rounded-md border border-border p-2.5"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {resource.title ?? resource.name}
                              </p>
                              <p className="truncate font-mono text-2xs text-muted-foreground">
                                {resource.uri}
                              </p>
                              {resource.description ? (
                                <p className="text-xs text-muted-foreground">
                                  {resource.description}
                                </p>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void handleToggleSubscribe(resource.uri, subscribed)}
                              >
                                {subscribed ? <T>Unsubscribe</T> : <T>Subscribe</T>}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                disabled={busy}
                                onClick={() => void handleReadAndInsertResource(resource.uri)}
                              >
                                <T>Read & insert</T>
                              </Button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {templates.length > 0 ? (
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-muted-foreground">
                        <T>Resource templates</T>
                      </p>
                      {templates.map((tpl) => {
                        const active = selectedTemplate?.uriTemplate === tpl.uriTemplate;
                        const params = extractUriTemplateParams(tpl.uriTemplate);
                        return (
                          <div
                            key={tpl.uriTemplate}
                            className="rounded-md border border-border p-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{tpl.title ?? tpl.name}</p>
                                <p className="truncate font-mono text-2xs text-muted-foreground">
                                  {tpl.uriTemplate}
                                </p>
                              </div>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  setSelectedTemplate(active ? null : tpl);
                                  setTemplateArgs({});
                                  setCompletions([]);
                                }}
                              >
                                {active ? <T>Close</T> : <T>Fill</T>}
                              </Button>
                            </div>
                            {active ? (
                              <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
                                {params.map((param) => (
                                  <div key={param} className="flex items-center gap-2">
                                    <Input
                                      size="sm"
                                      placeholder={param}
                                      value={templateArgs[param] ?? ""}
                                      onChange={(event) =>
                                        setTemplateArgs((prev) => ({
                                          ...prev,
                                          [param]: event.target.value,
                                        }))
                                      }
                                    />
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={() =>
                                        void handleCompleteTemplateArg(
                                          tpl.uriTemplate,
                                          param,
                                          templateArgs[param] ?? "",
                                        )
                                      }
                                    >
                                      <T>Complete</T>
                                    </Button>
                                  </div>
                                ))}
                                {completions.length > 0 ? (
                                  <div className="flex flex-wrap gap-1">
                                    {completions.map((suggestion) => (
                                      <button
                                        key={suggestion}
                                        type="button"
                                        className="rounded border border-border bg-muted px-2 py-0.5 text-2xs"
                                        onClick={() => {
                                          const firstParam = params[0];
                                          if (firstParam) {
                                            setTemplateArgs((prev) => ({
                                              ...prev,
                                              [firstParam]: suggestion,
                                            }));
                                          }
                                        }}
                                      >
                                        {suggestion}
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleReadAndInsertResource(
                                      expandUriTemplate(tpl.uriTemplate, templateArgs),
                                    )
                                  }
                                >
                                  <T>Read & insert</T>
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {resourceUpdates.length > 0 ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">
                        <T>Recent subscription updates</T>
                      </p>
                      {resourceUpdates.slice(0, 10).map((update) => (
                        <div
                          key={update.id}
                          className="flex items-center justify-between rounded border border-border/60 px-2 py-1 text-2xs"
                        >
                          <span className="truncate font-mono">
                            {update.server}: {update.uri}
                          </span>
                          <span className="shrink-0 text-muted-foreground">
                            {update.receivedAt}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {tab === "tasks" ? (
                <div className="space-y-2">
                  {tasks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No MCP tasks reported by this server.</T>
                    </p>
                  ) : (
                    tasks.map((task) => (
                      <div
                        key={task.taskId}
                        className="space-y-2 rounded-md border border-border p-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-mono text-xs font-medium">{task.taskId}</p>
                            <p className="text-xs text-muted-foreground">
                              <T>
                                Status: <Var>{task.status}</Var>
                              </T>
                              {task.statusMessage ? `: ${task.statusMessage}` : ""}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleCancelTask(task.taskId)}
                          >
                            <T>Cancel</T>
                          </Button>
                        </div>
                        {task.status === "input_required" ? (
                          <div className="flex items-center gap-2">
                            <Input
                              size="sm"
                              placeholder={gt`JSON input responses`}
                              value={taskResponseJson[task.taskId] ?? ""}
                              onChange={(event) =>
                                setTaskResponseJson((prev) => ({
                                  ...prev,
                                  [task.taskId]: event.target.value,
                                }))
                              }
                            />
                            <Button
                              type="button"
                              size="xs"
                              disabled={busy}
                              onClick={() => void handleUpdateTask(task.taskId)}
                            >
                              <T>Submit</T>
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === "skills" ? (
                <div className="space-y-2">
                  {skills.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No MCP skills advertised by this server.</T>
                    </p>
                  ) : (
                    skills.map((skill) => (
                      <div
                        key={skill.uri}
                        className="flex items-start justify-between gap-2 rounded-md border border-border p-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{skill.name}</p>
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {skill.uri}
                          </p>
                          {skill.description ? (
                            <p className="text-xs text-muted-foreground">{skill.description}</p>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleInsertSkill(skill)}
                        >
                          <T>Insert</T>
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === "events" ? (
                <div className="space-y-2">
                  {eventTypes.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No MCP event streams advertised by this server.</T>
                    </p>
                  ) : (
                    eventTypes.map((eventType) => (
                      <div
                        key={eventType.name}
                        className="flex items-start justify-between gap-2 rounded-md border border-border p-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{eventType.name}</p>
                          {eventType.description ? (
                            <p className="text-xs text-muted-foreground">{eventType.description}</p>
                          ) : null}
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handlePollEvent(eventType.name)}
                        >
                          <T>Poll</T>
                        </Button>
                      </div>
                    ))
                  )}
                  {polledEvents.length > 0 ? (
                    <pre className="max-h-48 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-2xs">
                      {JSON.stringify(polledEvents, null, 2)}
                    </pre>
                  ) : null}
                </div>
              ) : null}

              {tab === "roots" ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      size="sm"
                      className="flex-1"
                      placeholder="file:///path/to/workspace"
                      value={newRootUri}
                      onChange={(event) => setNewRootUri(event.target.value)}
                    />
                    <Input
                      size="sm"
                      className="w-40"
                      placeholder={gt`Label (optional)`}
                      value={newRootName}
                      onChange={(event) => setNewRootName(event.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !newRootUri.trim()}
                      onClick={() => {
                        const uri = newRootUri.trim();
                        const name = newRootName.trim() || undefined;
                        setNewRootUri("");
                        setNewRootName("");
                        void handleSaveRoots([...roots, { uri, ...(name ? { name } : {}) }]);
                      }}
                    >
                      <T>Add root</T>
                    </Button>
                  </div>
                  {roots.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No workspace roots configured for MCP servers.</T>
                    </p>
                  ) : (
                    roots.map((root) => (
                      <div
                        key={root.uri}
                        className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          {root.name ? <p className="text-xs font-medium">{root.name}</p> : null}
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {root.uri}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove root`}
                          disabled={busy}
                          onClick={() =>
                            void handleSaveRoots(
                              roots.filter((candidate) => candidate.uri !== root.uri),
                            )
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === "sampling" ? (
                <div className="space-y-2">
                  {samplingRequests.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No pending MCP sampling requests.</T>
                    </p>
                  ) : (
                    samplingRequests.map((req) => (
                      <div key={req.id} className="space-y-2 rounded-md border border-border p-2.5">
                        <p className="text-xs font-medium">{req.server}</p>
                        <pre className="max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-2xs whitespace-pre-wrap">
                          {formatSamplingRequestPreview(req)}
                        </pre>
                        <Input
                          size="sm"
                          placeholder={gt`Response text to return if approved`}
                          value={samplingReply[req.id] ?? ""}
                          onChange={(event) =>
                            setSamplingReply((prev) => ({ ...prev, [req.id]: event.target.value }))
                          }
                        />
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            size="xs"
                            disabled={busy}
                            onClick={() => void handleRespondSampling(req.id, true)}
                          >
                            <T>Approve</T>
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void handleRespondSampling(req.id, false)}
                          >
                            <T>Reject</T>
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              {tab === "logs" ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={gt`Minimum log level`}
                      value={currentServerSummary?.logLevel ?? "info"}
                      onChange={(event) =>
                        void handleSetLogLevel(event.target.value as McpLogLevel)
                      }
                      disabled={!selectedServer || busy}
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {MCP_LOG_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {level}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        void clearLogsCmd({
                          environmentId,
                          input: selectedServer ? { server: selectedServer } : {},
                        }).then(() => loadTab("logs", selectedServer));
                      }}
                    >
                      <T>Clear logs</T>
                    </Button>
                  </div>
                  {logs.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No MCP server log messages recorded yet.</T>
                    </p>
                  ) : (
                    logs.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded border border-border/70 px-2.5 py-1.5 font-mono text-2xs"
                      >
                        <span className="font-semibold">[{entry.level}]</span>{" "}
                        <span className="text-muted-foreground">
                          {entry.server}
                          {entry.logger ? `/${entry.logger}` : ""}:
                        </span>{" "}
                        <span>
                          {typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
