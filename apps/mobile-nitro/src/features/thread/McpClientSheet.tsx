import { RegistryContext, useAtomValue } from "@effect/atom-react";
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
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useCallback, useEffect, useState } from "react";
import { renderRoot, Text, TextInput, View, ViewController } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { mcpClientEnvironment } from "../../state/mcpClient.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Chip } from "./AgentRequestCards.tsx";

interface McpSheetTarget {
  readonly session: number;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly onInsertText: (text: string) => void;
}

const sheetTargetAtom = Atom.make<McpSheetTarget | null>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;
const uikit = () => (native ??= new T3UIKit());

function commandError(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const err = squashAtomCommandFailure(result);
  return err instanceof Error ? err.message : String(err);
}

export function openMcpClientSheet(input: Omit<McpSheetTarget, "session">): void {
  const target = { ...input, session: ++sessions };
  appAtomRegistry.set(sheetTargetAtom, target);
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SheetHost />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    mNow(msg("MCP Client")),
    "",
    true,
    () => {},
    () => {
      if (appAtomRegistry.get(sheetTargetAtom)?.session === target.session) {
        appAtomRegistry.set(sheetTargetAtom, null);
      }
    },
  );
}

function SheetHost() {
  const target = useAtomValue(sheetTargetAtom);
  return target === null ? null : <McpSheetContent key={target.session} target={target} />;
}

function McpSheetContent(props: { readonly target: McpSheetTarget }) {
  const { target } = props;
  const { environmentId, projectId } = target;
  const theme = useTheme();
  const m = useMessages();

  const [tab, setTab] = useState<McpInspectorTab>("prompts");
  const [servers, setServers] = useState<ReadonlyArray<McpServerCapabilitiesSummary>>([]);
  const [selectedServer, setSelectedServer] = useState("");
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

  const insertAndClose = (text: string) => {
    if (appAtomRegistry.get(sheetTargetAtom)?.session === target.session) {
      target.onInsertText(text);
      appAtomRegistry.set(sheetTargetAtom, null);
      uikit().dismissSheet();
    }
  };

  const loadServers = useCallback(
    async (refresh = false) => {
      setBusy(true);
      setError(null);
      const res = await runAtomCommand(
        appAtomRegistry,
        mcpClientEnvironment.listServers,
        { environmentId, input: { projectId, refresh } },
        { reportFailure: false },
      );
      setBusy(false);
      if (res._tag !== "Success") {
        setError(commandError(res));
        return;
      }
      setServers(res.value.servers);
      setSelectedServer((prev) => prev || (res.value.servers[0]?.name ?? ""));
    },
    [environmentId, projectId],
  );

  const loadTab = useCallback(
    async (nextTab: McpInspectorTab, serverName: string) => {
      setError(null);
      setStatusMessage(null);
      if (nextTab === "roots") {
        setBusy(true);
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.getRoots,
          { environmentId, input: undefined },
          { reportFailure: false },
        );
        setBusy(false);
        if (res._tag === "Success") setRoots(res.value.roots);
        else setError(commandError(res));
        return;
      }
      if (nextTab === "sampling") {
        setBusy(true);
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listSamplingRequests,
          { environmentId, input: undefined },
          { reportFailure: false },
        );
        setBusy(false);
        if (res._tag === "Success") setSamplingRequests(res.value.requests);
        else setError(commandError(res));
        return;
      }
      if (nextTab === "logs") {
        setBusy(true);
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listLogs,
          { environmentId, input: serverName ? { server: serverName } : {} },
          { reportFailure: false },
        );
        setBusy(false);
        if (res._tag === "Success") setLogs(res.value.logs);
        else setError(commandError(res));
        return;
      }
      if (!serverName) return;
      setBusy(true);
      if (nextTab === "prompts") {
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listPrompts,
          { environmentId, input: { server: serverName, projectId } },
          { reportFailure: false },
        );
        if (res._tag === "Success") setPrompts(res.value.prompts);
        else setError(commandError(res));
      } else if (nextTab === "resources") {
        const [res, updates] = await Promise.all([
          runAtomCommand(
            appAtomRegistry,
            mcpClientEnvironment.listResources,
            { environmentId, input: { server: serverName, projectId } },
            { reportFailure: false },
          ),
          runAtomCommand(
            appAtomRegistry,
            mcpClientEnvironment.listResourceUpdates,
            { environmentId, input: undefined },
            { reportFailure: false },
          ),
        ]);
        if (res._tag === "Success") {
          setResources(res.value.resources);
          setTemplates(res.value.resourceTemplates);
        } else {
          setError(commandError(res));
        }
        if (updates._tag === "Success") setResourceUpdates(updates.value.updates);
      } else if (nextTab === "tasks") {
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listTasks,
          { environmentId, input: { server: serverName, projectId } },
          { reportFailure: false },
        );
        if (res._tag === "Success") setTasks(res.value.tasks);
        else setError(commandError(res));
      } else if (nextTab === "skills") {
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listSkills,
          { environmentId, input: { server: serverName, projectId } },
          { reportFailure: false },
        );
        if (res._tag === "Success") setSkills(res.value.skills);
        else setError(commandError(res));
      } else if (nextTab === "events") {
        const res = await runAtomCommand(
          appAtomRegistry,
          mcpClientEnvironment.listEvents,
          { environmentId, input: { server: serverName, projectId } },
          { reportFailure: false },
        );
        if (res._tag === "Success") setEventTypes(res.value.events);
        else setError(commandError(res));
      }
      setBusy(false);
    },
    [environmentId, projectId],
  );

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadServers(false);
    });
    return () => {
      cancelled = true;
    };
  }, [loadServers]);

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
    { id: "prompts", label: m(msg("Prompts")) },
    { id: "resources", label: m(msg("Resources")) },
    { id: "tasks", label: m(msg("Tasks")) },
    { id: "skills", label: m(msg("Skills")) },
    { id: "events", label: m(msg("Events")) },
    { id: "roots", label: m(msg("Roots")) },
    { id: "sampling", label: m(msg("Sampling")) },
    { id: "logs", label: m(msg("Logs")) },
  ];

  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={28}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {servers.length === 0 ? (
          <Text fontSize={14} color={theme.muted}>
            {m(msg("No MCP servers configured"))}
          </Text>
        ) : (
          servers.map((server) => (
            <Chip
              key={server.name}
              label={server.name}
              selected={server.name === selectedServer}
              disabled={false}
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
          label={m(msg("Refresh"))}
          compact
          tone="secondary"
          disabled={busy}
          onPress={() => void loadServers(true).then(() => loadTab(tab, selectedServer))}
        />
      </View>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {tabs.map((entry) => (
          <Chip
            key={entry.id}
            label={entry.label}
            selected={entry.id === tab}
            disabled={false}
            onPress={() => {
              setTab(entry.id);
              setCompletions([]);
            }}
          />
        ))}
      </View>

      {error ? (
        <Text fontSize={13} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      ) : null}
      {statusMessage ? (
        <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
          {statusMessage}
        </Text>
      ) : null}

      {tab === "prompts" ? (
        <GroupedSection title={m(msg("Prompts"))}>
          {prompts.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No prompts exposed by this server."))}
              </Text>
            </View>
          ) : (
            prompts.map((prompt) => {
              const active = selectedPrompt?.name === prompt.name;
              return (
                <View key={prompt.name} layout={{ padding: 12, gap: 8 }}>
                  <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                    {prompt.title ?? prompt.name}
                  </Text>
                  {prompt.description ? (
                    <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                      {prompt.description}
                    </Text>
                  ) : null}
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    {prompt.arguments && prompt.arguments.length > 0 ? (
                      <Button
                        label={active ? m(msg("Hide args")) : m(msg("Arguments"))}
                        compact
                        tone="secondary"
                        onPress={() => {
                          setSelectedPrompt(active ? null : prompt);
                          setPromptArgs({});
                          setCompletions([]);
                        }}
                      />
                    ) : null}
                    <Button
                      label={m(msg("Insert"))}
                      compact
                      disabled={busy}
                      onPress={() => {
                        void (async () => {
                          setBusy(true);
                          const res = await runAtomCommand(
                            appAtomRegistry,
                            mcpClientEnvironment.getPrompt,
                            {
                              environmentId,
                              input: {
                                server: selectedServer,
                                projectId,
                                name: prompt.name,
                                arguments:
                                  Object.keys(promptArgs).length > 0 ? promptArgs : undefined,
                              },
                            },
                            { reportFailure: false },
                          );
                          setBusy(false);
                          if (res._tag !== "Success") {
                            setError(commandError(res));
                            return;
                          }
                          insertAndClose(formatMcpPromptMessages(res.value));
                        })();
                      }}
                    />
                  </View>
                  {active && prompt.arguments ? (
                    <View layout={{ gap: 8 }}>
                      {prompt.arguments.map((arg) => (
                        <View key={arg.name} layout={{ gap: 6 }}>
                          <TextInput
                            placeholder={`${arg.name}${arg.required ? " *" : ""}`}
                            defaultValue={promptArgs[arg.name] ?? ""}
                            onTextChanged={(change) =>
                              setPromptArgs((prev) => ({ ...prev, [arg.name]: change.text }))
                            }
                          />
                          <Button
                            label={m(msg("Complete"))}
                            compact
                            tone="secondary"
                            onPress={() => {
                              void runAtomCommand(
                                appAtomRegistry,
                                mcpClientEnvironment.complete,
                                {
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
                                },
                                { reportFailure: false },
                              ).then((res) => {
                                if (res._tag === "Success") setCompletions(res.value.values);
                                else setError(commandError(res));
                              });
                            }}
                          />
                        </View>
                      ))}
                      {completions.length > 0 ? (
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {completions.map((suggestion) => (
                            <Chip
                              key={suggestion}
                              label={suggestion}
                              selected={false}
                              disabled={busy}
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
        </GroupedSection>
      ) : null}

      {tab === "resources" ? (
        <GroupedSection title={m(msg("Resources"))}>
          {resources.length === 0 && templates.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No static resources listed."))}
              </Text>
            </View>
          ) : null}
          {resources.map((resource) => {
            const subscribed = currentServerSummary?.subscribedUris.includes(resource.uri) ?? false;
            return (
              <View key={resource.uri} layout={{ padding: 12, gap: 6 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {resource.title ?? resource.name}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {resource.uri}
                </Text>
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    label={subscribed ? m(msg("Unsubscribe")) : m(msg("Subscribe"))}
                    compact
                    tone="secondary"
                    disabled={busy}
                    onPress={() => {
                      void (async () => {
                        setBusy(true);
                        const res = await runAtomCommand(
                          appAtomRegistry,
                          subscribed
                            ? mcpClientEnvironment.unsubscribeResource
                            : mcpClientEnvironment.subscribeResource,
                          {
                            environmentId,
                            input: { server: selectedServer, projectId, uri: resource.uri },
                          },
                          { reportFailure: false },
                        );
                        setBusy(false);
                        if (res._tag !== "Success") {
                          setError(commandError(res));
                          return;
                        }
                        await loadServers(false);
                        setStatusMessage(
                          subscribed
                            ? m(msg`Unsubscribed from ${{ uri: resource.uri }}`)
                            : m(msg`Subscribed to ${{ uri: resource.uri }}`),
                        );
                      })();
                    }}
                  />
                  <Button
                    label={m(msg("Read & insert"))}
                    compact
                    disabled={busy}
                    onPress={() => {
                      void (async () => {
                        setBusy(true);
                        const res = await runAtomCommand(
                          appAtomRegistry,
                          mcpClientEnvironment.readResource,
                          {
                            environmentId,
                            input: { server: selectedServer, projectId, uri: resource.uri },
                          },
                          { reportFailure: false },
                        );
                        setBusy(false);
                        if (res._tag !== "Success") {
                          setError(commandError(res));
                          return;
                        }
                        insertAndClose(
                          formatMcpResourceContents(selectedServer, resource.uri, res.value),
                        );
                      })();
                    }}
                  />
                </View>
              </View>
            );
          })}
          {templates.map((tpl) => {
            const active = selectedTemplate?.uriTemplate === tpl.uriTemplate;
            const params = extractUriTemplateParams(tpl.uriTemplate);
            return (
              <View key={tpl.uriTemplate} layout={{ padding: 12, gap: 6 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {tpl.title ?? tpl.name}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {tpl.uriTemplate}
                </Text>
                <Button
                  label={active ? m(msg("Close")) : m(msg("Fill"))}
                  compact
                  tone="secondary"
                  onPress={() => {
                    setSelectedTemplate(active ? null : tpl);
                    setTemplateArgs({});
                    setCompletions([]);
                  }}
                />
                {active ? (
                  <View layout={{ gap: 8 }}>
                    {params.map((param) => (
                      <View key={param} layout={{ gap: 6 }}>
                        <TextInput
                          placeholder={param}
                          defaultValue={templateArgs[param] ?? ""}
                          onTextChanged={(change) =>
                            setTemplateArgs((prev) => ({ ...prev, [param]: change.text }))
                          }
                        />
                        <Button
                          label={m(msg("Complete"))}
                          compact
                          tone="secondary"
                          onPress={() => {
                            void runAtomCommand(
                              appAtomRegistry,
                              mcpClientEnvironment.complete,
                              {
                                environmentId,
                                input: {
                                  server: selectedServer,
                                  projectId,
                                  ref: { type: "ref/resource", uri: tpl.uriTemplate },
                                  argument: { name: param, value: templateArgs[param] ?? "" },
                                  context: { arguments: templateArgs },
                                },
                              },
                              { reportFailure: false },
                            ).then((res) => {
                              if (res._tag === "Success") setCompletions(res.value.values);
                              else setError(commandError(res));
                            });
                          }}
                        />
                      </View>
                    ))}
                    {completions.length > 0 ? (
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {completions.map((suggestion) => (
                          <Chip
                            key={suggestion}
                            label={suggestion}
                            selected={false}
                            disabled={busy}
                            onPress={() => {
                              const firstParam = params[0];
                              if (firstParam) {
                                setTemplateArgs((prev) => ({ ...prev, [firstParam]: suggestion }));
                              }
                            }}
                          />
                        ))}
                      </View>
                    ) : null}
                    <Button
                      label={m(msg("Read & insert"))}
                      compact
                      disabled={busy}
                      onPress={() => {
                        const expanded = expandUriTemplate(tpl.uriTemplate, templateArgs);
                        void (async () => {
                          setBusy(true);
                          const res = await runAtomCommand(
                            appAtomRegistry,
                            mcpClientEnvironment.readResource,
                            {
                              environmentId,
                              input: { server: selectedServer, projectId, uri: expanded },
                            },
                            { reportFailure: false },
                          );
                          setBusy(false);
                          if (res._tag !== "Success") {
                            setError(commandError(res));
                            return;
                          }
                          insertAndClose(
                            formatMcpResourceContents(selectedServer, expanded, res.value),
                          );
                        })();
                      }}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
          {resourceUpdates.length > 0 ? (
            <View layout={{ padding: 12, gap: 4 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                {m(msg("Recent subscription updates"))}
              </Text>
              {resourceUpdates.slice(0, 10).map((update) => (
                <Text key={update.id} fontSize={12} color={theme.muted} numberOfLines={0}>
                  {`${update.server}: ${update.uri}`}
                </Text>
              ))}
            </View>
          ) : null}
        </GroupedSection>
      ) : null}

      {tab === "tasks" ? (
        <GroupedSection title={m(msg("Tasks"))}>
          {tasks.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No MCP tasks reported by this server."))}
              </Text>
            </View>
          ) : (
            tasks.map((task) => (
              <View key={task.taskId} layout={{ padding: 12, gap: 8 }}>
                <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                  {task.taskId}
                </Text>
                <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                  {m(msg`Status: ${{ status: task.status }}`)}
                  {task.statusMessage ? `: ${task.statusMessage}` : ""}
                </Text>
                {task.status === "input_required" ? (
                  <View layout={{ gap: 6 }}>
                    <TextInput
                      placeholder={m(msg("JSON input responses"))}
                      defaultValue={taskResponseJson[task.taskId] ?? ""}
                      onTextChanged={(change) =>
                        setTaskResponseJson((prev) => ({ ...prev, [task.taskId]: change.text }))
                      }
                    />
                    <Button
                      label={m(msg("Submit"))}
                      compact
                      disabled={busy}
                      onPress={() => {
                        const raw = taskResponseJson[task.taskId]?.trim() || "{}";
                        let parsed: Record<string, unknown>;
                        try {
                          const val = JSON.parse(raw) as unknown;
                          if (!val || typeof val !== "object" || Array.isArray(val)) {
                            setError(m(msg("Task response must be a JSON object.")));
                            return;
                          }
                          parsed = val as Record<string, unknown>;
                        } catch {
                          setError(m(msg("Invalid JSON for task input response.")));
                          return;
                        }
                        void runAtomCommand(
                          appAtomRegistry,
                          mcpClientEnvironment.updateTask,
                          {
                            environmentId,
                            input: {
                              server: selectedServer,
                              projectId,
                              taskId: task.taskId,
                              inputResponses: parsed,
                            },
                          },
                          { reportFailure: false },
                        ).then((res) => {
                          if (res._tag !== "Success") setError(commandError(res));
                          else void loadTab("tasks", selectedServer);
                        });
                      }}
                    />
                  </View>
                ) : null}
                <Button
                  label={m(msg("Cancel"))}
                  compact
                  tone="secondary"
                  disabled={busy}
                  onPress={() => {
                    void runAtomCommand(
                      appAtomRegistry,
                      mcpClientEnvironment.cancelTask,
                      {
                        environmentId,
                        input: { server: selectedServer, projectId, taskId: task.taskId },
                      },
                      { reportFailure: false },
                    ).then((res) => {
                      if (res._tag !== "Success") setError(commandError(res));
                      else void loadTab("tasks", selectedServer);
                    });
                  }}
                />
              </View>
            ))
          )}
        </GroupedSection>
      ) : null}

      {tab === "skills" ? (
        <GroupedSection title={m(msg("Skills"))}>
          {skills.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No MCP skills advertised by this server."))}
              </Text>
            </View>
          ) : (
            skills.map((skill) => (
              <View key={skill.uri} layout={{ padding: 12, gap: 6 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {skill.name}
                </Text>
                {skill.description ? (
                  <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                    {skill.description}
                  </Text>
                ) : null}
                <Button
                  label={m(msg("Insert"))}
                  compact
                  disabled={busy}
                  onPress={() => {
                    void (async () => {
                      setBusy(true);
                      const res = await runAtomCommand(
                        appAtomRegistry,
                        mcpClientEnvironment.getSkill,
                        {
                          environmentId,
                          input: { server: selectedServer, projectId, uri: skill.uri },
                        },
                        { reportFailure: false },
                      );
                      setBusy(false);
                      if (res._tag !== "Success") {
                        setError(commandError(res));
                        return;
                      }
                      insertAndClose(formatMcpSkillContent(selectedServer, res.value));
                    })();
                  }}
                />
              </View>
            ))
          )}
        </GroupedSection>
      ) : null}

      {tab === "events" ? (
        <GroupedSection title={m(msg("Events"))}>
          {eventTypes.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No MCP event streams advertised by this server."))}
              </Text>
            </View>
          ) : (
            eventTypes.map((eventType) => (
              <View key={eventType.name} layout={{ padding: 12, gap: 6 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {eventType.name}
                </Text>
                {eventType.description ? (
                  <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                    {eventType.description}
                  </Text>
                ) : null}
                <Button
                  label={m(msg("Poll"))}
                  compact
                  disabled={busy}
                  onPress={() => {
                    void runAtomCommand(
                      appAtomRegistry,
                      mcpClientEnvironment.pollEvents,
                      {
                        environmentId,
                        input: {
                          server: selectedServer,
                          projectId,
                          event: eventType.name,
                          cursor: eventCursors[eventType.name],
                        },
                      },
                      { reportFailure: false },
                    ).then((res) => {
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
            <View layout={{ padding: 12 }}>
              <Text fontSize={12} color={theme.foreground} numberOfLines={0}>
                {JSON.stringify(polledEvents, null, 2)}
              </Text>
            </View>
          ) : null}
        </GroupedSection>
      ) : null}

      {tab === "roots" ? (
        <GroupedSection title={m(msg("Roots"))}>
          <View layout={{ padding: 12, gap: 8 }}>
            <TextInput
              placeholder="file:///path/to/workspace"
              defaultValue={newRootUri}
              onTextChanged={(change) => setNewRootUri(change.text)}
            />
            <TextInput
              placeholder={m(msg("Label (optional)"))}
              defaultValue={newRootName}
              onTextChanged={(change) => setNewRootName(change.text)}
            />
            <Button
              label={m(msg("Add root"))}
              compact
              disabled={busy || !newRootUri.trim()}
              onPress={() => {
                const uri = newRootUri.trim();
                const name = newRootName.trim() || undefined;
                setNewRootUri("");
                setNewRootName("");
                void runAtomCommand(
                  appAtomRegistry,
                  mcpClientEnvironment.setRoots,
                  {
                    environmentId,
                    input: { roots: [...roots, { uri, ...(name ? { name } : {}) }] },
                  },
                  { reportFailure: false },
                ).then((res) => {
                  if (res._tag === "Success") setRoots(res.value.roots);
                  else setError(commandError(res));
                });
              }}
            />
          </View>
          {roots.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No workspace roots configured for MCP servers."))}
              </Text>
            </View>
          ) : (
            roots.map((root) => (
              <View
                key={root.uri}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: 12,
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1 }}>
                  {root.name ? (
                    <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                      {root.name}
                    </Text>
                  ) : null}
                  <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                    {root.uri}
                  </Text>
                </View>
                <Button
                  label={m(msg("Remove"))}
                  compact
                  tone="secondary"
                  disabled={busy}
                  onPress={() => {
                    void runAtomCommand(
                      appAtomRegistry,
                      mcpClientEnvironment.setRoots,
                      {
                        environmentId,
                        input: { roots: roots.filter((c) => c.uri !== root.uri) },
                      },
                      { reportFailure: false },
                    ).then((res) => {
                      if (res._tag === "Success") setRoots(res.value.roots);
                      else setError(commandError(res));
                    });
                  }}
                />
              </View>
            ))
          )}
        </GroupedSection>
      ) : null}

      {tab === "sampling" ? (
        <GroupedSection title={m(msg("Sampling"))}>
          {samplingRequests.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No pending MCP sampling requests."))}
              </Text>
            </View>
          ) : (
            samplingRequests.map((req) => (
              <View key={req.id} layout={{ padding: 12, gap: 8 }}>
                <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                  {req.server}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {formatSamplingRequestPreview(req)}
                </Text>
                <TextInput
                  placeholder={m(msg("Response text to return if approved"))}
                  defaultValue={samplingReply[req.id] ?? ""}
                  onTextChanged={(change) =>
                    setSamplingReply((prev) => ({ ...prev, [req.id]: change.text }))
                  }
                />
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    label={m(msg("Approve"))}
                    compact
                    disabled={busy}
                    onPress={() => {
                      void runAtomCommand(
                        appAtomRegistry,
                        mcpClientEnvironment.respondSamplingRequest,
                        {
                          environmentId,
                          input: {
                            id: req.id,
                            approved: true,
                            responseText: samplingReply[req.id] || "",
                          },
                        },
                        { reportFailure: false },
                      ).then((res) => {
                        if (res._tag !== "Success") setError(commandError(res));
                        else void loadTab("sampling", selectedServer);
                      });
                    }}
                  />
                  <Button
                    label={m(msg("Reject"))}
                    compact
                    tone="secondary"
                    disabled={busy}
                    onPress={() => {
                      void runAtomCommand(
                        appAtomRegistry,
                        mcpClientEnvironment.respondSamplingRequest,
                        {
                          environmentId,
                          input: { id: req.id, approved: false },
                        },
                        { reportFailure: false },
                      ).then((res) => {
                        if (res._tag !== "Success") setError(commandError(res));
                        else void loadTab("sampling", selectedServer);
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
        </GroupedSection>
      ) : null}

      {tab === "logs" ? (
        <GroupedSection title={m(msg("Logs"))}>
          <View layout={{ padding: 12, gap: 8 }}>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {MCP_LOG_LEVELS.map((level: McpLogLevel) => (
                <Chip
                  key={level}
                  label={level}
                  selected={(currentServerSummary?.logLevel ?? "info") === level}
                  disabled={!selectedServer || busy}
                  onPress={() => {
                    if (!selectedServer) return;
                    void runAtomCommand(
                      appAtomRegistry,
                      mcpClientEnvironment.setLogLevel,
                      {
                        environmentId,
                        input: { server: selectedServer, projectId, level },
                      },
                      { reportFailure: false },
                    ).then((res) => {
                      if (res._tag !== "Success") setError(commandError(res));
                      else {
                        void loadServers(false);
                        setStatusMessage(m(msg`Log level set to ${{ level }}`));
                      }
                    });
                  }}
                />
              ))}
            </View>
            <Button
              label={m(msg("Clear logs"))}
              compact
              tone="secondary"
              disabled={busy}
              onPress={() => {
                void runAtomCommand(
                  appAtomRegistry,
                  mcpClientEnvironment.clearLogs,
                  {
                    environmentId,
                    input: selectedServer ? { server: selectedServer } : {},
                  },
                  { reportFailure: false },
                ).then(() => loadTab("logs", selectedServer));
              }}
            />
          </View>
          {logs.length === 0 ? (
            <View layout={{ padding: 12 }}>
              <Text fontSize={14} color={theme.muted}>
                {m(msg("No MCP server log messages recorded yet."))}
              </Text>
            </View>
          ) : (
            logs.map((entry) => (
              <View key={entry.id} layout={{ padding: 12 }}>
                <Text fontSize={12} color={theme.foreground} numberOfLines={0}>
                  {`[${entry.level}] ${entry.server}${entry.logger ? `/${entry.logger}` : ""}: ${
                    typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data)
                  }`}
                </Text>
              </View>
            ))
          )}
        </GroupedSection>
      ) : null}
    </ScrollPage>
  );
}
