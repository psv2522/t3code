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
import { T, Var, useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Sheet } from "../../components/ui/Sheet";
import { mcpClientEnvironment } from "../../state/mcpClient";
import { useAtomCommand } from "../../state/use-atom-command";

function commandError(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const err = squashAtomCommandFailure(result);
  return err instanceof Error ? err.message : String(err);
}

export function McpClientSheet(props: {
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

  const [prompts, setPrompts] = useState<ReadonlyArray<McpPromptEntry>>([]);
  const [selectedPrompt, setSelectedPrompt] = useState<McpPromptEntry | null>(null);
  const [promptArgs, setPromptArgs] = useState<Record<string, string>>({});
  const [completions, setCompletions] = useState<ReadonlyArray<string>>([]);

  const [resources, setResources] = useState<ReadonlyArray<McpResourceEntry>>([]);
  const [templates, setTemplates] = useState<ReadonlyArray<McpResourceTemplateEntry>>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<McpResourceTemplateEntry | null>(null);
  const [templateArgs, setTemplateArgs] = useState<Record<string, string>>({});
  const [resourceUpdates, setResourceUpdates] = useState<
    ReadonlyArray<McpResourceNotificationEntry>
  >([]);

  const [tasks, setTasks] = useState<ReadonlyArray<McpTaskEntry>>([]);
  const [taskResponseJson, setTaskResponseJson] = useState<Record<string, string>>({});
  const [skills, setSkills] = useState<ReadonlyArray<McpSkillEntry>>([]);
  const [eventTypes, setEventTypes] = useState<ReadonlyArray<McpEventTypeEntry>>([]);
  const [eventCursors, setEventCursors] = useState<Record<string, string>>({});
  const [polledEvents, setPolledEvents] = useState<ReadonlyArray<unknown>>([]);
  const [roots, setRoots] = useState<ReadonlyArray<McpRootEntry>>([]);
  const [newRootUri, setNewRootUri] = useState("");
  const [newRootName, setNewRootName] = useState("");
  const [samplingRequests, setSamplingRequests] = useState<ReadonlyArray<McpSamplingRequestEntry>>(
    [],
  );
  const [samplingReply, setSamplingReply] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<ReadonlyArray<McpLogEntry>>([]);

  const currentServerSummary = servers.find((s) => s.name === selectedServer);

  const loadServers = useCallback(
    async (refresh = false) => {
      setBusy(true);
      setError(null);
      const res = await listServersCmd({ environmentId, input: { projectId, refresh } });
      setBusy(false);
      if (res._tag !== "Success") {
        setError(commandError(res));
        return;
      }
      setServers(res.value.servers);
      setSelectedServer((prev) => prev || (res.value.servers[0]?.name ?? ""));
    },
    [environmentId, listServersCmd, projectId],
  );

  const loadTab = useCallback(
    async (nextTab: McpInspectorTab, serverName: string) => {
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
    },
    [
      environmentId,
      getRootsCmd,
      listEventsCmd,
      listLogsCmd,
      listPromptsCmd,
      listResourceUpdatesCmd,
      listResourcesCmd,
      listSamplingCmd,
      listSkillsCmd,
      listTasksCmd,
      projectId,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches configured MCP servers over RPC when opening the sheet
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadServers(false);
    });
    return () => {
      cancelled = true;
    };
  }, [loadServers]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the selected MCP tab over RPC when tab or server changes
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadTab(tab, selectedServer);
    });
    return () => {
      cancelled = true;
    };
  }, [loadTab, selectedServer, tab]);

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
    <Sheet title={gt`MCP Client`} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-3 px-5 pt-2 pb-8"
      >
        <View className="flex-row flex-wrap items-center gap-2">
          {servers.length === 0 ? (
            <Text className="text-sm text-foreground-muted">
              <T>No MCP servers configured</T>
            </Text>
          ) : (
            servers.map((server) => (
              <Chip
                key={server.name}
                label={server.name}
                size="small"
                selected={server.name === selectedServer}
                onPress={() => {
                  setSelectedServer(server.name);
                  setSelectedPrompt(null);
                  setSelectedTemplate(null);
                  setCompletions([]);
                }}
              />
            ))
          )}
          <Button
            label={gt`Refresh`}
            size="compact"
            tone="secondary"
            disabled={busy}
            onPress={() => void loadServers(true).then(() => loadTab(tab, selectedServer))}
          />
        </View>

        <View className="flex-row flex-wrap gap-1.5">
          {tabs.map((entry) => (
            <Chip
              key={entry.id}
              label={entry.label}
              size="small"
              selected={entry.id === tab}
              onPress={() => {
                setTab(entry.id);
                setCompletions([]);
              }}
            />
          ))}
        </View>

        {error ? (
          <View className="rounded-xl border border-danger/40 bg-danger/10 p-3">
            <Text className="text-xs text-danger">{error}</Text>
          </View>
        ) : null}
        {statusMessage ? (
          <Text className="text-xs text-foreground-secondary">{statusMessage}</Text>
        ) : null}

        {tab === "prompts" ? (
          <View className="gap-2">
            {prompts.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No prompts exposed by this server.</T>
              </Text>
            ) : (
              prompts.map((prompt) => {
                const active = selectedPrompt?.name === prompt.name;
                return (
                  <View
                    key={prompt.name}
                    className="gap-2 rounded-xl border border-border-subtle bg-card p-3"
                  >
                    <Text className="font-t3-medium text-sm text-foreground">
                      {prompt.title ?? prompt.name}
                    </Text>
                    {prompt.description ? (
                      <Text className="text-xs text-foreground-muted">{prompt.description}</Text>
                    ) : null}
                    <View className="flex-row gap-2">
                      {prompt.arguments && prompt.arguments.length > 0 ? (
                        <Button
                          label={active ? gt`Hide args` : gt`Arguments`}
                          size="compact"
                          tone="secondary"
                          onPress={() => {
                            setSelectedPrompt(active ? null : prompt);
                            setPromptArgs({});
                            setCompletions([]);
                          }}
                        />
                      ) : null}
                      <Button
                        label={gt`Insert`}
                        size="compact"
                        disabled={busy}
                        onPress={() => {
                          void (async () => {
                            setBusy(true);
                            const res = await getPromptCmd({
                              environmentId,
                              input: {
                                server: selectedServer,
                                projectId,
                                name: prompt.name,
                                arguments:
                                  Object.keys(promptArgs).length > 0 ? promptArgs : undefined,
                              },
                            });
                            setBusy(false);
                            if (res._tag !== "Success") {
                              setError(commandError(res));
                              return;
                            }
                            onInsertText(formatMcpPromptMessages(res.value));
                            onClose();
                          })();
                        }}
                      />
                    </View>
                    {active && prompt.arguments ? (
                      <View className="gap-2 pt-1">
                        {prompt.arguments.map((arg) => (
                          <View key={arg.name} className="gap-1.5">
                            <TextInput
                              placeholder={`${arg.name}${arg.required ? " *" : ""}`}
                              value={promptArgs[arg.name] ?? ""}
                              onChangeText={(next) =>
                                setPromptArgs((prev) => ({ ...prev, [arg.name]: next }))
                              }
                            />
                            <Button
                              label={gt`Complete`}
                              size="compact"
                              tone="secondary"
                              onPress={() => {
                                void completeCmd({
                                  environmentId,
                                  input: {
                                    server: selectedServer,
                                    projectId,
                                    ref: { type: "ref/prompt", name: prompt.name },
                                    argument: {
                                      name: arg.name,
                                      value: promptArgs[arg.name] ?? "",
                                    },
                                    context: { arguments: promptArgs },
                                  },
                                }).then((res) => {
                                  if (res._tag === "Success") setCompletions(res.value.values);
                                  else setError(commandError(res));
                                });
                              }}
                            />
                          </View>
                        ))}
                        {completions.length > 0 ? (
                          <View className="flex-row flex-wrap gap-1.5">
                            {completions.map((suggestion) => (
                              <Chip
                                key={suggestion}
                                label={suggestion}
                                size="small"
                                onPress={() => {
                                  const firstArg = prompt.arguments?.[0]?.name;
                                  if (firstArg) {
                                    setPromptArgs((prev) => ({ ...prev, [firstArg]: suggestion }));
                                  }
                                }}
                              />
                            ))}
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {tab === "resources" ? (
          <View className="gap-2.5">
            {resources.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No static resources listed.</T>
              </Text>
            ) : (
              resources.map((resource) => {
                const subscribed =
                  currentServerSummary?.subscribedUris.includes(resource.uri) ?? false;
                return (
                  <View
                    key={resource.uri}
                    className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3"
                  >
                    <Text className="font-t3-medium text-sm text-foreground">
                      {resource.title ?? resource.name}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{resource.uri}</Text>
                    <View className="flex-row gap-2">
                      <Button
                        label={subscribed ? gt`Unsubscribe` : gt`Subscribe`}
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        onPress={() => {
                          void (async () => {
                            setBusy(true);
                            const res = subscribed
                              ? await unsubscribeResourceCmd({
                                  environmentId,
                                  input: { server: selectedServer, projectId, uri: resource.uri },
                                })
                              : await subscribeResourceCmd({
                                  environmentId,
                                  input: { server: selectedServer, projectId, uri: resource.uri },
                                });
                            setBusy(false);
                            if (res._tag !== "Success") {
                              setError(commandError(res));
                              return;
                            }
                            await loadServers(false);
                            setStatusMessage(
                              subscribed
                                ? gt`Unsubscribed from ${{ uri: resource.uri }}`
                                : gt`Subscribed to ${{ uri: resource.uri }}`,
                            );
                          })();
                        }}
                      />
                      <Button
                        label={gt`Read & insert`}
                        size="compact"
                        disabled={busy}
                        onPress={() => {
                          void (async () => {
                            setBusy(true);
                            const res = await readResourceCmd({
                              environmentId,
                              input: { server: selectedServer, projectId, uri: resource.uri },
                            });
                            setBusy(false);
                            if (res._tag !== "Success") {
                              setError(commandError(res));
                              return;
                            }
                            onInsertText(
                              formatMcpResourceContents(selectedServer, resource.uri, res.value),
                            );
                            onClose();
                          })();
                        }}
                      />
                    </View>
                  </View>
                );
              })
            )}

            {templates.map((tpl) => {
              const active = selectedTemplate?.uriTemplate === tpl.uriTemplate;
              const params = extractUriTemplateParams(tpl.uriTemplate);
              return (
                <View
                  key={tpl.uriTemplate}
                  className="gap-2 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="font-t3-medium text-sm text-foreground">
                    {tpl.title ?? tpl.name}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{tpl.uriTemplate}</Text>
                  <Button
                    label={active ? gt`Close` : gt`Fill`}
                    size="compact"
                    tone="secondary"
                    onPress={() => {
                      setSelectedTemplate(active ? null : tpl);
                      setTemplateArgs({});
                      setCompletions([]);
                    }}
                  />
                  {active ? (
                    <View className="gap-2">
                      {params.map((param) => (
                        <View key={param} className="gap-1.5">
                          <TextInput
                            placeholder={param}
                            value={templateArgs[param] ?? ""}
                            onChangeText={(next) =>
                              setTemplateArgs((prev) => ({ ...prev, [param]: next }))
                            }
                          />
                          <Button
                            label={gt`Complete`}
                            size="compact"
                            tone="secondary"
                            onPress={() => {
                              void completeCmd({
                                environmentId,
                                input: {
                                  server: selectedServer,
                                  projectId,
                                  ref: { type: "ref/resource", uri: tpl.uriTemplate },
                                  argument: { name: param, value: templateArgs[param] ?? "" },
                                  context: { arguments: templateArgs },
                                },
                              }).then((res) => {
                                if (res._tag === "Success") setCompletions(res.value.values);
                                else setError(commandError(res));
                              });
                            }}
                          />
                        </View>
                      ))}
                      {completions.length > 0 ? (
                        <View className="flex-row flex-wrap gap-1.5">
                          {completions.map((suggestion) => (
                            <Chip
                              key={suggestion}
                              label={suggestion}
                              size="small"
                              onPress={() => {
                                const firstParam = params[0];
                                if (firstParam) {
                                  setTemplateArgs((prev) => ({
                                    ...prev,
                                    [firstParam]: suggestion,
                                  }));
                                }
                              }}
                            />
                          ))}
                        </View>
                      ) : null}
                      <Button
                        label={gt`Read & insert`}
                        size="compact"
                        disabled={busy}
                        onPress={() => {
                          const expanded = expandUriTemplate(tpl.uriTemplate, templateArgs);
                          void (async () => {
                            setBusy(true);
                            const res = await readResourceCmd({
                              environmentId,
                              input: { server: selectedServer, projectId, uri: expanded },
                            });
                            setBusy(false);
                            if (res._tag !== "Success") {
                              setError(commandError(res));
                              return;
                            }
                            onInsertText(
                              formatMcpResourceContents(selectedServer, expanded, res.value),
                            );
                            onClose();
                          })();
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}

            {resourceUpdates.length > 0 ? (
              <View className="gap-1">
                <Text className="font-t3-medium text-xs text-foreground-secondary">
                  <T>Recent subscription updates</T>
                </Text>
                {resourceUpdates.slice(0, 10).map((update) => (
                  <Text key={update.id} className="text-xs text-foreground-muted">
                    {update.server}: {update.uri}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {tab === "tasks" ? (
          <View className="gap-2">
            {tasks.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No MCP tasks reported by this server.</T>
              </Text>
            ) : (
              tasks.map((task) => (
                <View
                  key={task.taskId}
                  className="gap-2 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="font-t3-medium text-xs text-foreground">{task.taskId}</Text>
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      Status: <Var>{task.status}</Var>
                    </T>
                    {task.statusMessage ? `: ${task.statusMessage}` : ""}
                  </Text>
                  {task.status === "input_required" ? (
                    <View className="gap-1.5">
                      <TextInput
                        placeholder={gt`JSON input responses`}
                        value={taskResponseJson[task.taskId] ?? ""}
                        onChangeText={(next) =>
                          setTaskResponseJson((prev) => ({ ...prev, [task.taskId]: next }))
                        }
                      />
                      <Button
                        label={gt`Submit`}
                        size="compact"
                        disabled={busy}
                        onPress={() => {
                          const raw = taskResponseJson[task.taskId]?.trim() || "{}";
                          let parsed: Record<string, unknown>;
                          try {
                            const val = JSON.parse(raw) as unknown;
                            if (!val || typeof val !== "object" || Array.isArray(val)) {
                              setError(gt`Task response must be a JSON object.`);
                              return;
                            }
                            parsed = val as Record<string, unknown>;
                          } catch {
                            setError(gt`Invalid JSON for task input response.`);
                            return;
                          }
                          void updateTaskCmd({
                            environmentId,
                            input: {
                              server: selectedServer,
                              projectId,
                              taskId: task.taskId,
                              inputResponses: parsed,
                            },
                          }).then((res) => {
                            if (res._tag !== "Success") setError(commandError(res));
                            else void loadTab("tasks", selectedServer);
                          });
                        }}
                      />
                    </View>
                  ) : null}
                  <Button
                    label={gt`Cancel`}
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    onPress={() => {
                      void cancelTaskCmd({
                        environmentId,
                        input: { server: selectedServer, projectId, taskId: task.taskId },
                      }).then((res) => {
                        if (res._tag !== "Success") setError(commandError(res));
                        else void loadTab("tasks", selectedServer);
                      });
                    }}
                  />
                </View>
              ))
            )}
          </View>
        ) : null}

        {tab === "skills" ? (
          <View className="gap-2">
            {skills.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No MCP skills advertised by this server.</T>
              </Text>
            ) : (
              skills.map((skill) => (
                <View
                  key={skill.uri}
                  className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="font-t3-medium text-sm text-foreground">{skill.name}</Text>
                  {skill.description ? (
                    <Text className="text-xs text-foreground-muted">{skill.description}</Text>
                  ) : null}
                  <Button
                    label={gt`Insert`}
                    size="compact"
                    disabled={busy}
                    onPress={() => {
                      void (async () => {
                        setBusy(true);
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
                      })();
                    }}
                  />
                </View>
              ))
            )}
          </View>
        ) : null}

        {tab === "events" ? (
          <View className="gap-2">
            {eventTypes.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No MCP event streams advertised by this server.</T>
              </Text>
            ) : (
              eventTypes.map((eventType) => (
                <View
                  key={eventType.name}
                  className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="font-t3-medium text-sm text-foreground">{eventType.name}</Text>
                  {eventType.description ? (
                    <Text className="text-xs text-foreground-muted">{eventType.description}</Text>
                  ) : null}
                  <Button
                    label={gt`Poll`}
                    size="compact"
                    disabled={busy}
                    onPress={() => {
                      void pollEventsCmd({
                        environmentId,
                        input: {
                          server: selectedServer,
                          projectId,
                          event: eventType.name,
                          cursor: eventCursors[eventType.name],
                        },
                      }).then((res) => {
                        if (res._tag !== "Success") {
                          setError(commandError(res));
                          return;
                        }
                        if (res.value.nextCursor) {
                          setEventCursors((prev) => ({
                            ...prev,
                            [eventType.name]: res.value.nextCursor!,
                          }));
                        }
                        setPolledEvents(res.value.events);
                      });
                    }}
                  />
                </View>
              ))
            )}
            {polledEvents.length > 0 ? (
              <Text className="rounded-xl bg-subtle p-3 font-mono text-xs text-foreground">
                {JSON.stringify(polledEvents, null, 2)}
              </Text>
            ) : null}
          </View>
        ) : null}

        {tab === "roots" ? (
          <View className="gap-2">
            <TextInput
              placeholder="file:///path/to/workspace"
              value={newRootUri}
              onChangeText={setNewRootUri}
            />
            <TextInput
              placeholder={gt`Label (optional)`}
              value={newRootName}
              onChangeText={setNewRootName}
            />
            <Button
              label={gt`Add root`}
              size="compact"
              disabled={busy || !newRootUri.trim()}
              onPress={() => {
                const uri = newRootUri.trim();
                const name = newRootName.trim() || undefined;
                setNewRootUri("");
                setNewRootName("");
                void setRootsCmd({
                  environmentId,
                  input: { roots: [...roots, { uri, ...(name ? { name } : {}) }] },
                }).then((res) => {
                  if (res._tag === "Success") setRoots(res.value.roots);
                  else setError(commandError(res));
                });
              }}
            />
            {roots.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No workspace roots configured for MCP servers.</T>
              </Text>
            ) : (
              roots.map((root) => (
                <View
                  key={root.uri}
                  className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <View className="min-w-0 flex-1">
                    {root.name ? (
                      <Text className="font-t3-medium text-xs text-foreground">{root.name}</Text>
                    ) : null}
                    <Text className="text-xs text-foreground-muted">{root.uri}</Text>
                  </View>
                  <Button
                    label={gt`Remove`}
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    onPress={() => {
                      void setRootsCmd({
                        environmentId,
                        input: { roots: roots.filter((c) => c.uri !== root.uri) },
                      }).then((res) => {
                        if (res._tag === "Success") setRoots(res.value.roots);
                        else setError(commandError(res));
                      });
                    }}
                  />
                </View>
              ))
            )}
          </View>
        ) : null}

        {tab === "sampling" ? (
          <View className="gap-2">
            {samplingRequests.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No pending MCP sampling requests.</T>
              </Text>
            ) : (
              samplingRequests.map((req) => (
                <View
                  key={req.id}
                  className="gap-2 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="font-t3-medium text-xs text-foreground">{req.server}</Text>
                  <Text className="rounded-lg bg-subtle p-2 text-xs text-foreground-muted">
                    {formatSamplingRequestPreview(req)}
                  </Text>
                  <TextInput
                    placeholder={gt`Response text to return if approved`}
                    value={samplingReply[req.id] ?? ""}
                    onChangeText={(next) =>
                      setSamplingReply((prev) => ({ ...prev, [req.id]: next }))
                    }
                  />
                  <View className="flex-row gap-2">
                    <Button
                      label={gt`Approve`}
                      size="compact"
                      disabled={busy}
                      onPress={() => {
                        void respondSamplingCmd({
                          environmentId,
                          input: {
                            id: req.id,
                            approved: true,
                            responseText: samplingReply[req.id] || "",
                          },
                        }).then((res) => {
                          if (res._tag !== "Success") setError(commandError(res));
                          else void loadTab("sampling", selectedServer);
                        });
                      }}
                    />
                    <Button
                      label={gt`Reject`}
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      onPress={() => {
                        void respondSamplingCmd({
                          environmentId,
                          input: { id: req.id, approved: false },
                        }).then((res) => {
                          if (res._tag !== "Success") setError(commandError(res));
                          else void loadTab("sampling", selectedServer);
                        });
                      }}
                    />
                  </View>
                </View>
              ))
            )}
          </View>
        ) : null}

        {tab === "logs" ? (
          <View className="gap-2">
            <View className="flex-row flex-wrap gap-1.5">
              {MCP_LOG_LEVELS.map((level: McpLogLevel) => (
                <Chip
                  key={level}
                  label={level}
                  size="small"
                  selected={(currentServerSummary?.logLevel ?? "info") === level}
                  disabled={!selectedServer || busy}
                  onPress={() => {
                    if (!selectedServer) return;
                    void setLogLevelCmd({
                      environmentId,
                      input: { server: selectedServer, projectId, level },
                    }).then((res) => {
                      if (res._tag !== "Success") setError(commandError(res));
                      else {
                        void loadServers(false);
                        setStatusMessage(gt`Log level set to ${{ level }}`);
                      }
                    });
                  }}
                />
              ))}
            </View>
            <Button
              label={gt`Clear logs`}
              size="compact"
              tone="secondary"
              disabled={busy}
              onPress={() => {
                void clearLogsCmd({
                  environmentId,
                  input: selectedServer ? { server: selectedServer } : {},
                }).then(() => loadTab("logs", selectedServer));
              }}
            />
            {logs.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                <T>No MCP server log messages recorded yet.</T>
              </Text>
            ) : (
              logs.map((entry) => (
                <View key={entry.id} className="rounded-lg bg-subtle p-2">
                  <Text className="text-xs text-foreground">
                    [{entry.level}] {entry.server}
                    {entry.logger ? `/${entry.logger}` : ""}:{" "}
                    {typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data)}
                  </Text>
                </View>
              ))
            )}
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
