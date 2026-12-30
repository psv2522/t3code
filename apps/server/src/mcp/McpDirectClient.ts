// oxlint-disable effecttsgo/global-json-in-effect -- forwards opaque MCP JSON-RPC payloads to external servers
import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  McpClientError,
  type McpClientCompleteInput,
  type McpClientCompleteResult,
  type McpClientGetPromptInput,
  type McpClientGetPromptResult,
  type McpClientGetSkillInput,
  type McpClientGetSkillResult,
  type McpClientListEventsResult,
  type McpClientListLogsInput,
  type McpClientListLogsResult,
  type McpClientListPromptsInput,
  type McpClientListPromptsResult,
  type McpClientListResourcesInput,
  type McpClientListResourcesResult,
  type McpClientListResourceUpdatesResult,
  type McpClientListSamplingResult,
  type McpClientListServersInput,
  type McpClientListServersResult,
  type McpClientListSkillsResult,
  type McpClientListTasksResult,
  type McpClientPollEventsInput,
  type McpClientPollEventsResult,
  type McpClientReadResourceInput,
  type McpClientReadResourceResult,
  type McpClientResourceSubscriptionInput,
  type McpClientRespondSamplingInput,
  type McpClientRootsResult,
  type McpClientSetLogLevelInput,
  type McpClientSetRootsInput,
  type McpClientTargetInput,
  type McpClientTaskInput,
  type McpClientUpdateTaskInput,
  type McpEventTypeEntry,
  type McpLogEntry,
  type McpLogLevel,
  type McpPromptEntry,
  type McpResourceEntry,
  type McpResourceNotificationEntry,
  type McpResourceTemplateEntry,
  type McpRootEntry,
  type McpSamplingRequestEntry,
  type McpServerCapabilitiesSummary,
  type McpSkillEntry,
  type McpTaskEntry,
} from "@t3tools/contracts/mcpClient";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as SpawnWorker from "../process/SpawnWorker.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import { connectStdio } from "./StdioMcp.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";
import { resolveAgentTools } from "./resolveAgentTools.ts";

const PROTOCOL_2026 = "2026-07-28";
const PROTOCOL_2025 = "2025-11-25";
const REQUEST_TIMEOUT = "20 seconds";
const MAX_LOGS_PER_SERVER = 200;
const MAX_RESOURCE_UPDATES = 200;
const MAX_TRACKED_TASKS = 100;

const CLIENT_INFO = { name: "t3-code", version: "1.0.0" } as const;

const CLIENT_CAPABILITIES = {
  roots: { listChanged: true },
  sampling: { tools: {} },
  elicitation: { form: {}, url: {} },
  extensions: {
    "io.modelcontextprotocol/tasks": {},
    "io.modelcontextprotocol/skills": {},
    "io.modelcontextprotocol/events": {},
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
} as const;

interface DiscoveredServer {
  readonly protocolVersion: string;
  readonly stateless: boolean;
  readonly sessionId?: string;
  readonly capabilities: Readonly<Record<string, unknown>>;
}

interface PendingSampling {
  readonly entry: McpSamplingRequestEntry;
  readonly resolve: (result: {
    readonly approved: boolean;
    readonly responseText?: string;
    readonly model?: string;
  }) => void;
}

interface StdioHandle {
  readonly fingerprint: string;
  readonly connection: ReturnType<typeof connectStdio>;
  readonly discovered: DiscoveredServer;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return Predicate.isObject(value) && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const BASE64_HEADER_PREFIX = "=?base64?";
const BASE64_HEADER_SUFFIX = "?=";

function routingHeaderValue(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) &&
    value.trim() === value &&
    !(value.startsWith(BASE64_HEADER_PREFIX) && value.endsWith(BASE64_HEADER_SUFFIX))
    ? value
    : `${BASE64_HEADER_PREFIX}${Buffer.from(value, "utf8").toString("base64")}${BASE64_HEADER_SUFFIX}`;
}

function routingHeaders(
  method: string,
  params?: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const named = method === "tools/call" || method === "prompts/get" || method === "resources/read";
  if (!named || params === undefined) return { "mcp-method": method };
  const target = params[method === "resources/read" ? "uri" : "name"];
  return typeof target === "string"
    ? { "mcp-method": method, "mcp-name": routingHeaderValue(target) }
    : { "mcp-method": method };
}

function summarizeCapabilities(
  server: ResolvedMcpServer,
  discovered: DiscoveredServer | undefined,
  state: {
    readonly logLevel?: McpLogLevel;
    readonly subscribedUris: ReadonlyArray<string>;
    readonly logCount: number;
    readonly pendingSamplingCount: number;
    readonly error?: string;
  },
): McpServerCapabilitiesSummary {
  const caps = discovered?.capabilities ?? {};
  const resourcesCap = asRecord(caps.resources);
  const extensionsCap = asRecord(caps.extensions);
  const experimentalCap = asRecord(caps.experimental);
  return {
    name: server.name,
    transport: server.transport.type,
    ...(discovered?.protocolVersion === undefined
      ? {}
      : { protocolVersion: discovered.protocolVersion }),
    tools: caps.tools !== undefined,
    resources: caps.resources !== undefined,
    resourceSubscriptions: resourcesCap?.subscribe === true || caps.subscriptions !== undefined,
    prompts: caps.prompts !== undefined,
    completions: caps.completions !== undefined,
    logging: caps.logging !== undefined || discovered?.stateless === true,
    extensions: {
      tasks:
        extensionsCap?.["io.modelcontextprotocol/tasks"] !== undefined ||
        caps.tasks !== undefined ||
        experimentalCap?.tasks !== undefined,
      skills: extensionsCap?.["io.modelcontextprotocol/skills"] !== undefined,
      events: extensionsCap?.["io.modelcontextprotocol/events"] !== undefined,
      ui:
        extensionsCap?.["io.modelcontextprotocol/ui"] !== undefined ||
        experimentalCap?.["io.modelcontextprotocol/ui"] !== undefined,
    },
    ...(state.logLevel === undefined ? {} : { logLevel: state.logLevel }),
    subscribedUris: [...state.subscribedUris],
    logCount: state.logCount,
    pendingSamplingCount: state.pendingSamplingCount,
    ...(state.error === undefined ? {} : { error: state.error }),
  };
}

function parseTaskEntry(raw: unknown): McpTaskEntry | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  const taskId = asString(rec.taskId) ?? asString(rec.id);
  const status = asString(rec.status);
  if (taskId === undefined || status === undefined) return undefined;
  const inputRequests = asRecord(rec.inputRequests);
  return {
    taskId,
    status,
    ...(asString(rec.statusMessage) === undefined
      ? {}
      : { statusMessage: asString(rec.statusMessage)! }),
    ...(asString(rec.createdAt) === undefined ? {} : { createdAt: asString(rec.createdAt)! }),
    ...(asString(rec.lastUpdatedAt) === undefined
      ? {}
      : { lastUpdatedAt: asString(rec.lastUpdatedAt)! }),
    ...(asNumber(rec.pollIntervalMs) === undefined
      ? asNumber(rec.pollInterval) === undefined
        ? {}
        : { pollIntervalMs: asNumber(rec.pollInterval)! }
      : { pollIntervalMs: asNumber(rec.pollIntervalMs)! }),
    ...("result" in rec && rec.result !== undefined ? { result: rec.result } : {}),
    ...(inputRequests === undefined ? {} : { inputRequests: { ...inputRequests } }),
  };
}

export class McpDirectClient extends Context.Service<
  McpDirectClient,
  {
    readonly listServers: (
      input: McpClientListServersInput,
    ) => Effect.Effect<McpClientListServersResult, McpClientError>;
    readonly listTools: (
      input: McpClientTargetInput,
    ) => Effect.Effect<ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>, McpClientError>;
    readonly callTool: (input: {
      readonly server: string;
      readonly projectId?: ProjectId | null;
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    }) => Effect.Effect<ProviderAdapter.ProviderAdapterMcpCallToolResult, McpClientError>;
    readonly listResources: (
      input: McpClientListResourcesInput,
    ) => Effect.Effect<McpClientListResourcesResult, McpClientError>;
    readonly readResource: (
      input: McpClientReadResourceInput,
    ) => Effect.Effect<McpClientReadResourceResult, McpClientError>;
    readonly subscribeResource: (
      input: McpClientResourceSubscriptionInput,
    ) => Effect.Effect<void, McpClientError>;
    readonly unsubscribeResource: (
      input: McpClientResourceSubscriptionInput,
    ) => Effect.Effect<void, McpClientError>;
    readonly listResourceUpdates: () => Effect.Effect<McpClientListResourceUpdatesResult>;
    readonly listPrompts: (
      input: McpClientListPromptsInput,
    ) => Effect.Effect<McpClientListPromptsResult, McpClientError>;
    readonly getPrompt: (
      input: McpClientGetPromptInput,
    ) => Effect.Effect<McpClientGetPromptResult, McpClientError>;
    readonly complete: (
      input: McpClientCompleteInput,
    ) => Effect.Effect<McpClientCompleteResult, McpClientError>;
    readonly listTasks: (
      input: McpClientTargetInput,
    ) => Effect.Effect<McpClientListTasksResult, McpClientError>;
    readonly getTask: (input: McpClientTaskInput) => Effect.Effect<McpTaskEntry, McpClientError>;
    readonly updateTask: (
      input: McpClientUpdateTaskInput,
    ) => Effect.Effect<McpTaskEntry, McpClientError>;
    readonly cancelTask: (input: McpClientTaskInput) => Effect.Effect<McpTaskEntry, McpClientError>;
    readonly listSkills: (
      input: McpClientTargetInput,
    ) => Effect.Effect<McpClientListSkillsResult, McpClientError>;
    readonly getSkill: (
      input: McpClientGetSkillInput,
    ) => Effect.Effect<McpClientGetSkillResult, McpClientError>;
    readonly listEvents: (
      input: McpClientTargetInput,
    ) => Effect.Effect<McpClientListEventsResult, McpClientError>;
    readonly pollEvents: (
      input: McpClientPollEventsInput,
    ) => Effect.Effect<McpClientPollEventsResult, McpClientError>;
    readonly getRoots: () => Effect.Effect<McpClientRootsResult>;
    readonly setRoots: (input: McpClientSetRootsInput) => Effect.Effect<McpClientRootsResult>;
    readonly setLogLevel: (input: McpClientSetLogLevelInput) => Effect.Effect<void, McpClientError>;
    readonly listLogs: (input: McpClientListLogsInput) => Effect.Effect<McpClientListLogsResult>;
    readonly clearLogs: (input: McpClientListLogsInput) => Effect.Effect<void>;
    readonly listSamplingRequests: () => Effect.Effect<McpClientListSamplingResult>;
    readonly respondSamplingRequest: (
      input: McpClientRespondSamplingInput,
    ) => Effect.Effect<void, McpClientError>;
  }
>()("t3/mcp/McpDirectClient") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const http = yield* HttpClient.HttpClient;

  let nextId = 1;
  let nextLogId = 1;
  let nextUpdateId = 1;
  let nextSamplingId = 1;

  const discoveredCache = new Map<string, DiscoveredServer>();
  const stdioHandles = new Map<string, StdioHandle>();
  const logLevels = new Map<string, McpLogLevel>();
  const logsByServer = new Map<string, Array<McpLogEntry>>();
  const subscriptionsByServer = new Map<string, Set<string>>();
  const resourceUpdates: Array<McpResourceNotificationEntry> = [];
  const trackedTasks = new Map<string, Map<string, McpTaskEntry>>();
  const pendingSampling = new Map<string, PendingSampling>();
  let roots: Array<McpRootEntry> = [];

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const handle of stdioHandles.values()) {
        handle.connection.close();
      }
      stdioHandles.clear();
      for (const pending of pendingSampling.values()) {
        pending.resolve({ approved: false });
      }
      pendingSampling.clear();
    }),
  );

  const fail = (
    server: string,
    reason: McpClientError["reason"],
    detail?: string,
    cause?: unknown,
  ) =>
    new McpClientError({
      server,
      reason,
      ...(detail === undefined ? {} : { detail }),
      ...(cause === undefined ? {} : { cause }),
    });

  const recordLog = (server: string, level: string, logger: string | undefined, data: unknown) => {
    const bucket = logsByServer.get(server) ?? [];
    bucket.push({
      id: `log-${nextLogId++}`,
      server,
      level,
      ...(logger === undefined ? {} : { logger }),
      data,
      receivedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    });
    if (bucket.length > MAX_LOGS_PER_SERVER) {
      bucket.splice(0, bucket.length - MAX_LOGS_PER_SERVER);
    }
    logsByServer.set(server, bucket);
  };

  const recordResourceUpdate = (server: string, uri: string) => {
    resourceUpdates.push({
      id: `res-${nextUpdateId++}`,
      server,
      uri,
      receivedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    });
    if (resourceUpdates.length > MAX_RESOURCE_UPDATES) {
      resourceUpdates.splice(0, resourceUpdates.length - MAX_RESOURCE_UPDATES);
    }
  };

  const trackTask = (server: string, task: McpTaskEntry) => {
    const bucket = trackedTasks.get(server) ?? new Map<string, McpTaskEntry>();
    bucket.set(task.taskId, task);
    if (bucket.size > MAX_TRACKED_TASKS) {
      const oldest = bucket.keys().next().value;
      if (oldest !== undefined) bucket.delete(oldest);
    }
    trackedTasks.set(server, bucket);
  };

  const handleServerPush = (
    serverName: string,
    sendReply: (msg: Record<string, unknown>) => void,
    message: Readonly<Record<string, unknown>>,
  ) => {
    const method = asString(message.method);
    const id = message.id;
    const params = asRecord(message.params) ?? {};
    if (method === undefined) return;

    if (method === "notifications/message") {
      recordLog(serverName, asString(params.level) ?? "info", asString(params.logger), params.data);
      return;
    }

    if (method === "notifications/resources/updated") {
      const uri = asString(params.uri);
      if (uri !== undefined) recordResourceUpdate(serverName, uri);
      return;
    }

    if (method === "notifications/tasks/status") {
      const task = parseTaskEntry(params);
      if (task !== undefined) trackTask(serverName, task);
      return;
    }

    if (id === undefined) return;

    if (method === "ping") {
      sendReply({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "roots/list") {
      sendReply({ jsonrpc: "2.0", id, result: { roots } });
      return;
    }

    if (method === "sampling/createMessage") {
      const reqId = `sampling-${nextSamplingId++}`;
      const entry: McpSamplingRequestEntry = {
        id: reqId,
        server: serverName,
        messages: Array.isArray(params.messages) ? params.messages : [],
        ...(asString(params.systemPrompt) === undefined
          ? {}
          : { systemPrompt: asString(params.systemPrompt)! }),
        ...(params.modelPreferences === undefined
          ? {}
          : { modelPreferences: params.modelPreferences }),
        ...(asNumber(params.maxTokens) === undefined
          ? {}
          : { maxTokens: asNumber(params.maxTokens)! }),
        receivedAt: DateTime.formatIso(DateTime.nowUnsafe()),
      };
      pendingSampling.set(reqId, {
        entry,
        resolve: ({ approved, responseText, model }) => {
          if (!approved) {
            sendReply({
              jsonrpc: "2.0",
              id,
              error: { code: -1, message: "User rejected sampling request." },
            });
            return;
          }
          sendReply({
            jsonrpc: "2.0",
            id,
            result: {
              role: "assistant",
              content: { type: "text", text: responseText ?? "" },
              model: model ?? "user-approved",
              stopReason: "endTurn",
            },
          });
        },
      });
      return;
    }

    sendReply({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  };

  const resolveServer = Effect.fn("McpDirectClient.resolveServer")(function* (
    serverName: string,
    projectId?: ProjectId | null,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) =>
        fail(serverName, "request-failed", "Could not read settings.", cause),
      ),
    );
    const tools = resolveAgentTools(settings, projectId ?? null);
    const found = tools.servers.find((candidate) => candidate.name === serverName);
    if (found === undefined) {
      return yield* fail(serverName, "server-not-found");
    }
    return found;
  });

  const httpPostRaw = Effect.fn("McpDirectClient.httpPostRaw")(function* (
    server: ResolvedMcpServer,
    payload: Record<string, unknown>,
    extraHeaders: Record<string, string>,
  ) {
    if (server.transport.type !== "http") {
      return yield* fail(server.name, "request-failed", "Expected HTTP MCP server.");
    }
    const url = server.transport.url;
    if (parseCredentialDestination(url) === undefined) {
      return yield* fail(server.name, "request-failed", "Refused untrusted MCP server address.");
    }
    const token = yield* oauth.accessToken(server);
    const configured = Object.fromEntries(
      Object.entries(mcpServerVariableRecord(server.transport.headers)).filter(
        ([header]) => token === undefined || header.toLowerCase() !== "authorization",
      ),
    );
    let req = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        ...configured,
        ...extraHeaders,
      }),
      HttpClientRequest.setBody(HttpBody.text(JSON.stringify(payload), "application/json")),
    );
    if (token !== undefined) {
      req = HttpClientRequest.bearerToken(req, token);
    }
    const response = yield* http.execute(req).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        fail(server.name, "request-failed", `Could not reach MCP server "${server.name}".`, cause),
      ),
    );
    if (response.status === 401) {
      return yield* fail(server.name, "sign-in-required");
    }
    if (response.status >= 400) {
      return yield* fail(
        server.name,
        "request-failed",
        `MCP server "${server.name}" responded with HTTP ${response.status}.`,
      );
    }
    const sessionId = response.headers["mcp-session-id"];
    const contentType = response.headers["content-type"] ?? "";
    const text = yield* response.text.pipe(
      Effect.mapError((cause) =>
        fail(server.name, "request-failed", "Failed to read MCP response.", cause),
      ),
    );
    if (text.trim() === "") {
      return { sessionId, messages: [] as Array<Readonly<Record<string, unknown>>> };
    }
    const messages: Array<Readonly<Record<string, unknown>>> = [];
    if (contentType.includes("text/event-stream")) {
      const fetchResp = new Response(text, { headers: { "content-type": contentType } });
      yield* Stream.runForEach(
        responsePayloads(fetchResp, (cause) =>
          fail(server.name, "request-failed", "Invalid SSE response from MCP server.", cause),
        ),
        (entry) =>
          Effect.sync(() => {
            const rec = asRecord(entry);
            if (rec !== undefined) messages.push(rec);
          }),
      );
    } else {
      const parsed = yield* Effect.try({
        try: (): unknown => JSON.parse(text),
        catch: (cause) =>
          fail(server.name, "request-failed", "Invalid JSON from MCP server.", cause),
      });
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const rec = asRecord(item);
          if (rec !== undefined) messages.push(rec);
        }
      } else {
        const rec = asRecord(parsed);
        if (rec !== undefined) messages.push(rec);
      }
    }
    for (const msg of messages) {
      if (asString(msg.method) !== undefined) {
        handleServerPush(server.name, () => undefined, msg);
      }
    }
    return { sessionId, messages };
  });

  const stdioFingerprint = (server: ResolvedMcpServer): string => {
    if (server.transport.type !== "stdio") return "";
    return JSON.stringify([
      server.transport.command,
      server.transport.args,
      mcpServerVariableRecord(server.transport.env),
    ]);
  };

  const ensureStdio = Effect.fn("McpDirectClient.ensureStdio")(function* (
    server: ResolvedMcpServer,
  ) {
    if (server.transport.type !== "stdio") {
      return yield* fail(server.name, "request-failed", "Expected stdio MCP server.");
    }
    const fp = stdioFingerprint(server);
    const existing = stdioHandles.get(server.name);
    if (existing !== undefined && existing.fingerprint === fp && !existing.connection.closed) {
      return existing;
    }
    existing?.connection.close();
    stdioHandles.delete(server.name);

    const env = {
      ...process.env,
      ...mcpServerVariableRecord(server.transport.env),
    };
    const child = SpawnWorker.spawnPiped(server.transport.command, [...server.transport.args], {
      env,
      windowsHide: true,
    });
    child.stderr?.resume();
    let connRef: ReturnType<typeof connectStdio> | undefined;
    const connection = connectStdio(child, (msg) => {
      handleServerPush(server.name, (reply) => connRef?.send(reply as never), msg);
    });
    connRef = connection;

    const discovered = yield* Effect.tryPromise({
      try: async () => {
        // Probe 2026-07-28 server/discover first; fall back to 2025-11-25 initialize.
        const discoverReply = await connection.ask({
          jsonrpc: "2.0",
          id: nextId++,
          method: "server/discover",
          params: {},
        });
        const discoverResult = asRecord(discoverReply.result);
        const supportedVersions = Array.isArray(discoverResult?.protocolVersions)
          ? discoverResult.protocolVersions.filter((v): v is string => typeof v === "string")
          : [];
        if (discoverResult !== undefined && supportedVersions.includes(PROTOCOL_2026)) {
          return {
            protocolVersion: PROTOCOL_2026,
            stateless: true,
            capabilities: asRecord(discoverResult.capabilities) ?? {},
          } satisfies DiscoveredServer;
        }
        const initResult = await connection.initialize({
          jsonrpc: "2.0",
          id: nextId++,
          method: "initialize",
          params: {
            protocolVersion: PROTOCOL_2025,
            capabilities: CLIENT_CAPABILITIES,
            clientInfo: CLIENT_INFO,
          },
        });
        const initRec = asRecord(initResult) ?? {};
        return {
          protocolVersion: asString(initRec.protocolVersion) ?? PROTOCOL_2025,
          stateless: false,
          capabilities: asRecord(initRec.capabilities) ?? {},
        } satisfies DiscoveredServer;
      },
      catch: (cause) => {
        connection.close();
        return fail(
          server.name,
          "request-failed",
          `Failed to start stdio MCP server "${server.name}".`,
          cause,
        );
      },
    }).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () =>
          Effect.fail(
            fail(server.name, "request-failed", `MCP request timed out on "${server.name}".`),
          ),
      }),
    );

    const handle: StdioHandle = { fingerprint: fp, connection, discovered };
    stdioHandles.set(server.name, handle);
    discoveredCache.set(server.name, discovered);
    return handle;
  });

  const ensureHttpDiscovered = Effect.fn("McpDirectClient.ensureHttpDiscovered")(function* (
    server: ResolvedMcpServer,
    forceRefresh = false,
  ) {
    const cached = discoveredCache.get(server.name);
    if (!forceRefresh && cached !== undefined) return cached;

    // 1. Try 2026-07-28 server/discover
    const discoverAttempt = yield* httpPostRaw(
      server,
      { jsonrpc: "2.0", id: nextId++, method: "server/discover", params: {} },
      { "mcp-method": "server/discover" },
    ).pipe(Effect.option);
    if (discoverAttempt._tag === "Some") {
      const reply = discoverAttempt.value.messages.find((m) => m.result !== undefined);
      const res = asRecord(reply?.result);
      const versions = Array.isArray(res?.protocolVersions)
        ? res.protocolVersions.filter((v): v is string => typeof v === "string")
        : [];
      if (res !== undefined && versions.includes(PROTOCOL_2026)) {
        const discovered: DiscoveredServer = {
          protocolVersion: PROTOCOL_2026,
          stateless: true,
          capabilities: asRecord(res.capabilities) ?? {},
        };
        discoveredCache.set(server.name, discovered);
        return discovered;
      }
    }

    // 2. Fallback to 2025-11-25 initialize + notifications/initialized
    const initResp = yield* httpPostRaw(
      server,
      {
        jsonrpc: "2.0",
        id: nextId++,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_2025,
          capabilities: CLIENT_CAPABILITIES,
          clientInfo: CLIENT_INFO,
        },
      },
      {},
    );
    const initReply = initResp.messages.find(
      (m) => m.result !== undefined || m.error !== undefined,
    );
    const initErr = asRecord(initReply?.error);
    if (initErr !== undefined) {
      return yield* fail(
        server.name,
        "request-failed",
        asString(initErr.message) ?? "MCP initialize failed.",
      );
    }
    const initResult = asRecord(initReply?.result) ?? {};
    const protocolVersion = asString(initResult.protocolVersion) ?? PROTOCOL_2025;
    const sessionId = initResp.sessionId;
    yield* httpPostRaw(
      server,
      { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
      {
        "mcp-protocol-version": protocolVersion,
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      },
    ).pipe(Effect.ignore);

    const discovered: DiscoveredServer = {
      protocolVersion,
      stateless: false,
      ...(sessionId === undefined ? {} : { sessionId }),
      capabilities: asRecord(initResult.capabilities) ?? {},
    };
    discoveredCache.set(server.name, discovered);
    return discovered;
  });

  const rpcRequest = Effect.fn("McpDirectClient.rpcRequest")(function* (
    server: ResolvedMcpServer,
    method: string,
    params: Record<string, unknown> = {},
  ) {
    const id = nextId++;
    const logLevel = logLevels.get(server.name);

    if (server.transport.type === "stdio") {
      const handle = yield* ensureStdio(server);
      const wireParams: Record<string, unknown> = handle.discovered.stateless
        ? {
            ...params,
            _meta: {
              ...asRecord(params._meta),
              "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
              "io.modelcontextprotocol/clientCapabilities": CLIENT_CAPABILITIES,
              "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
              ...(logLevel === undefined ? {} : { "io.modelcontextprotocol/logLevel": logLevel }),
            },
          }
        : params;
      const reply = yield* Effect.tryPromise({
        try: () => handle.connection.ask({ jsonrpc: "2.0", id, method, params: wireParams }),
        catch: (cause) =>
          fail(server.name, "request-failed", `MCP ${method} failed on "${server.name}".`, cause),
      }).pipe(
        Effect.timeoutOrElse({
          duration: REQUEST_TIMEOUT,
          orElse: () =>
            Effect.fail(
              fail(server.name, "request-failed", `MCP request timed out on "${server.name}".`),
            ),
        }),
      );
      const err = asRecord(reply.error);
      if (err !== undefined) {
        const code = asNumber(err.code);
        return yield* fail(
          server.name,
          code === -32601 ? "unsupported" : "request-failed",
          asString(err.message) ?? `MCP ${method} returned an error.`,
        );
      }
      return asRecord(reply.result) ?? {};
    }

    const discovered = yield* ensureHttpDiscovered(server);
    const wireParams: Record<string, unknown> = discovered.stateless
      ? {
          ...params,
          _meta: {
            ...asRecord(params._meta),
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
            "io.modelcontextprotocol/clientCapabilities": CLIENT_CAPABILITIES,
            "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
            ...(logLevel === undefined ? {} : { "io.modelcontextprotocol/logLevel": logLevel }),
          },
        }
      : params;
    const extraHeaders: Record<string, string> = discovered.stateless
      ? {
          "mcp-protocol-version": PROTOCOL_2026,
          ...routingHeaders(method, params),
        }
      : {
          "mcp-protocol-version": discovered.protocolVersion,
          ...(discovered.sessionId === undefined ? {} : { "mcp-session-id": discovered.sessionId }),
        };
    const resp = yield* httpPostRaw(
      server,
      { jsonrpc: "2.0", id, method, params: wireParams },
      extraHeaders,
    );
    const reply =
      resp.messages.find((m) => m.id === id) ??
      resp.messages.find((m) => m.result !== undefined || m.error !== undefined);
    const err = asRecord(reply?.error);
    if (err !== undefined) {
      const code = asNumber(err.code);
      return yield* fail(
        server.name,
        code === -32601 ? "unsupported" : "request-failed",
        asString(err.message) ?? `MCP ${method} returned an error.`,
      );
    }
    return asRecord(reply?.result) ?? {};
  });

  const listServers: McpDirectClient["Service"]["listServers"] = Effect.fn(
    "McpDirectClient.listServers",
  )(function* (input) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => fail("", "request-failed", "Could not read settings.", cause)),
    );
    const resolved = resolveAgentTools(settings, input.projectId ?? null);
    const servers = yield* Effect.forEach(
      resolved.servers,
      (server) =>
        Effect.gen(function* () {
          let discovered: DiscoveredServer | undefined = input.refresh
            ? undefined
            : discoveredCache.get(server.name);
          let errorText: string | undefined;
          if (discovered === undefined) {
            const probe =
              server.transport.type === "http"
                ? yield* ensureHttpDiscovered(server, input.refresh === true).pipe(Effect.result)
                : yield* ensureStdio(server).pipe(
                    Effect.map((handle) => handle.discovered),
                    Effect.result,
                  );
            if (Result.isSuccess(probe)) {
              discovered = probe.success;
            } else {
              errorText = probe.failure.message;
            }
          }
          const subscribedUris = Array.from(subscriptionsByServer.get(server.name) ?? []);
          const logCount = logsByServer.get(server.name)?.length ?? 0;
          let pendingSamplingCount = 0;
          for (const pending of pendingSampling.values()) {
            if (pending.entry.server === server.name) pendingSamplingCount += 1;
          }
          return summarizeCapabilities(server, discovered, {
            ...(logLevels.get(server.name) === undefined
              ? {}
              : { logLevel: logLevels.get(server.name)! }),
            subscribedUris,
            logCount,
            pendingSamplingCount,
            ...(errorText === undefined ? {} : { error: errorText }),
          });
        }),
      { concurrency: 4 },
    );
    return { servers };
  });

  const listTools: McpDirectClient["Service"]["listTools"] = Effect.fn("McpDirectClient.listTools")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const tools: Array<ProviderAdapter.ProviderAdapterMcpTool> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const res = yield* rpcRequest(server, "tools/list", cursor ? { cursor } : {});
        const batch = Array.isArray(res.tools) ? res.tools : [];
        for (const item of batch) {
          const rec = asRecord(item);
          const name = asString(rec?.name);
          if (rec === undefined || name === undefined) continue;
          tools.push({
            name,
            inputSchema: asRecord(rec.inputSchema) ?? { type: "object" },
            ...(asString(rec.description) === undefined
              ? {}
              : { description: asString(rec.description)! }),
            ...(rec.outputSchema === undefined ? {} : { outputSchema: rec.outputSchema }),
            ...(rec.annotations === undefined ? {} : { annotations: rec.annotations }),
            ...(rec._meta === undefined ? {} : { _meta: rec._meta }),
          });
        }
        cursor = asString(res.nextCursor);
        if (cursor === undefined) break;
      }
      return tools;
    },
  );

  const callTool: McpDirectClient["Service"]["callTool"] = Effect.fn("McpDirectClient.callTool")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const res = yield* rpcRequest(server, "tools/call", {
        name: input.name,
        arguments: input.arguments,
      });
      const maybeTask = parseTaskEntry(res.task ?? (res.taskId !== undefined ? res : undefined));
      if (maybeTask !== undefined) trackTask(server.name, maybeTask);
      return {
        content: Array.isArray(res.content) ? res.content : [],
        ...("structuredContent" in res && res.structuredContent !== undefined
          ? { structuredContent: res.structuredContent }
          : {}),
        ...(res.isError === true ? { isError: true } : {}),
        ...("_meta" in res && res._meta !== undefined ? { _meta: res._meta } : {}),
      };
    },
  );

  const listResources: McpDirectClient["Service"]["listResources"] = Effect.fn(
    "McpDirectClient.listResources",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const [resList, tplList] = yield* Effect.all([
      rpcRequest(server, "resources/list", input.cursor ? { cursor: input.cursor } : {}),
      rpcRequest(server, "resources/templates/list", {}).pipe(
        Effect.orElseSucceed(() => ({ resourceTemplates: [] })),
      ),
    ]);
    const resources: Array<McpResourceEntry> = [];
    for (const item of Array.isArray(resList.resources) ? resList.resources : []) {
      const rec = asRecord(item);
      const uri = asString(rec?.uri);
      const name = asString(rec?.name);
      if (rec === undefined || uri === undefined || name === undefined) continue;
      resources.push({
        uri,
        name,
        ...(asString(rec.title) === undefined ? {} : { title: asString(rec.title)! }),
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(asString(rec.mimeType) === undefined ? {} : { mimeType: asString(rec.mimeType)! }),
        ...(asNumber(rec.size) === undefined ? {} : { size: asNumber(rec.size)! }),
      });
    }
    const resourceTemplates: Array<McpResourceTemplateEntry> = [];
    for (const item of Array.isArray(tplList.resourceTemplates) ? tplList.resourceTemplates : []) {
      const rec = asRecord(item);
      const uriTemplate = asString(rec?.uriTemplate);
      const name = asString(rec?.name);
      if (rec === undefined || uriTemplate === undefined || name === undefined) continue;
      resourceTemplates.push({
        uriTemplate,
        name,
        ...(asString(rec.title) === undefined ? {} : { title: asString(rec.title)! }),
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(asString(rec.mimeType) === undefined ? {} : { mimeType: asString(rec.mimeType)! }),
      });
    }
    const nextCursor = asString(resList.nextCursor);
    return {
      resources,
      resourceTemplates,
      ...(nextCursor === undefined ? {} : { nextCursor }),
    };
  });

  const readResource: McpDirectClient["Service"]["readResource"] = Effect.fn(
    "McpDirectClient.readResource",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "resources/read", { uri: input.uri });
    return { contents: Array.isArray(res.contents) ? res.contents : [] };
  });

  const subscribeResource: McpDirectClient["Service"]["subscribeResource"] = Effect.fn(
    "McpDirectClient.subscribeResource",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const subs = subscriptionsByServer.get(server.name) ?? new Set<string>();
    const discovered = discoveredCache.get(server.name);
    if (discovered?.stateless) {
      // 2026-07-28 uses subscriptions/listen; track intent & open notification listener when stdio is active.
      subs.add(input.uri);
      subscriptionsByServer.set(server.name, subs);
      const handle = stdioHandles.get(server.name);
      if (handle !== undefined && !handle.connection.closed) {
        handle.connection.send({
          jsonrpc: "2.0",
          id: nextId++,
          method: "subscriptions/listen",
          params: {
            notifications: {
              resourceSubscriptions: Array.from(subs),
              resourcesListChanged: true,
            },
          },
        });
      }
      return;
    }
    yield* rpcRequest(server, "resources/subscribe", { uri: input.uri });
    subs.add(input.uri);
    subscriptionsByServer.set(server.name, subs);
  });

  const unsubscribeResource: McpDirectClient["Service"]["unsubscribeResource"] = Effect.fn(
    "McpDirectClient.unsubscribeResource",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const subs = subscriptionsByServer.get(server.name);
    const discovered = discoveredCache.get(server.name);
    if (!discovered?.stateless) {
      yield* rpcRequest(server, "resources/unsubscribe", { uri: input.uri }).pipe(Effect.ignore);
    }
    subs?.delete(input.uri);
  });

  const listResourceUpdates: McpDirectClient["Service"]["listResourceUpdates"] = () =>
    Effect.sync(() => ({ updates: [...resourceUpdates] }));

  const listPrompts: McpDirectClient["Service"]["listPrompts"] = Effect.fn(
    "McpDirectClient.listPrompts",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(
      server,
      "prompts/list",
      input.cursor ? { cursor: input.cursor } : {},
    );
    const prompts: Array<McpPromptEntry> = [];
    for (const item of Array.isArray(res.prompts) ? res.prompts : []) {
      const rec = asRecord(item);
      const name = asString(rec?.name);
      if (rec === undefined || name === undefined) continue;
      const args = Array.isArray(rec.arguments)
        ? rec.arguments.flatMap((arg) => {
            const argRec = asRecord(arg);
            const argName = asString(argRec?.name);
            if (argRec === undefined || argName === undefined) return [];
            return [
              {
                name: argName,
                ...(asString(argRec.description) === undefined
                  ? {}
                  : { description: asString(argRec.description)! }),
                ...(typeof argRec.required === "boolean" ? { required: argRec.required } : {}),
              },
            ];
          })
        : undefined;
      prompts.push({
        name,
        ...(asString(rec.title) === undefined ? {} : { title: asString(rec.title)! }),
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(args === undefined ? {} : { arguments: args }),
      });
    }
    const nextCursor = asString(res.nextCursor);
    return { prompts, ...(nextCursor === undefined ? {} : { nextCursor }) };
  });

  const getPrompt: McpDirectClient["Service"]["getPrompt"] = Effect.fn("McpDirectClient.getPrompt")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const res = yield* rpcRequest(server, "prompts/get", {
        name: input.name,
        ...(input.arguments === undefined ? {} : { arguments: input.arguments }),
      });
      const messages = Array.isArray(res.messages)
        ? res.messages.flatMap((entry) => {
            const rec = asRecord(entry);
            const role = asString(rec?.role);
            if (rec === undefined || role === undefined) return [];
            return [{ role, content: rec.content }];
          })
        : [];
      return {
        ...(asString(res.description) === undefined
          ? {}
          : { description: asString(res.description)! }),
        messages,
      };
    },
  );

  const complete: McpDirectClient["Service"]["complete"] = Effect.fn("McpDirectClient.complete")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const res = yield* rpcRequest(server, "completion/complete", {
        ref: input.ref,
        argument: input.argument,
        ...(input.context === undefined ? {} : { context: input.context }),
      });
      const completion = asRecord(res.completion) ?? {};
      const values = Array.isArray(completion.values)
        ? completion.values.filter((v): v is string => typeof v === "string")
        : [];
      return {
        values,
        ...(asNumber(completion.total) === undefined ? {} : { total: asNumber(completion.total)! }),
        ...(typeof completion.hasMore === "boolean" ? { hasMore: completion.hasMore } : {}),
      };
    },
  );

  const listTasks: McpDirectClient["Service"]["listTasks"] = Effect.fn("McpDirectClient.listTasks")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      // 2025-11-25 supports tasks/list; 2026-07-28 removed tasks/list in favor of client-tracked handles.
      const remote = yield* rpcRequest(server, "tasks/list", {}).pipe(
        Effect.orElseSucceed(() => ({ tasks: [] })),
      );
      for (const item of Array.isArray(remote.tasks) ? remote.tasks : []) {
        const parsed = parseTaskEntry(item);
        if (parsed !== undefined) trackTask(server.name, parsed);
      }
      const bucket = trackedTasks.get(server.name);
      return { tasks: bucket ? Array.from(bucket.values()) : [] };
    },
  );

  const getTask: McpDirectClient["Service"]["getTask"] = Effect.fn("McpDirectClient.getTask")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const res = yield* rpcRequest(server, "tasks/get", { taskId: input.taskId });
      const parsed = parseTaskEntry(res.task ?? res);
      if (parsed === undefined) {
        return yield* fail(
          server.name,
          "request-failed",
          "Server returned an invalid task payload.",
        );
      }
      trackTask(server.name, parsed);
      return parsed;
    },
  );

  const updateTask: McpDirectClient["Service"]["updateTask"] = Effect.fn(
    "McpDirectClient.updateTask",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "tasks/update", {
      taskId: input.taskId,
      inputResponses: input.inputResponses,
    });
    const parsed = parseTaskEntry(res.task ?? res);
    if (parsed === undefined) {
      return yield* fail(server.name, "request-failed", "Server returned an invalid task update.");
    }
    trackTask(server.name, parsed);
    return parsed;
  });

  const cancelTask: McpDirectClient["Service"]["cancelTask"] = Effect.fn(
    "McpDirectClient.cancelTask",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "tasks/cancel", { taskId: input.taskId });
    const parsed = parseTaskEntry(res.task ?? res) ?? { taskId: input.taskId, status: "cancelled" };
    trackTask(server.name, parsed);
    return parsed;
  });

  const listSkills: McpDirectClient["Service"]["listSkills"] = Effect.fn(
    "McpDirectClient.listSkills",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "skills/list", {});
    const skills: Array<McpSkillEntry> = [];
    for (const item of Array.isArray(res.skills) ? res.skills : []) {
      const rec = asRecord(item);
      const uri = asString(rec?.uri);
      const name = asString(rec?.name);
      if (rec === undefined || uri === undefined || name === undefined) continue;
      skills.push({
        uri,
        name,
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(asString(rec.digest) === undefined ? {} : { digest: asString(rec.digest)! }),
        ...(asNumber(rec.size) === undefined ? {} : { size: asNumber(rec.size)! }),
      });
    }
    return { skills };
  });

  const getSkill: McpDirectClient["Service"]["getSkill"] = Effect.fn("McpDirectClient.getSkill")(
    function* (input) {
      const server = yield* resolveServer(input.server, input.projectId);
      const res = yield* rpcRequest(server, "skills/get", { uri: input.uri });
      const rec = asRecord(res.skill) ?? res;
      const skill: McpSkillEntry = {
        uri: asString(rec.uri) ?? input.uri,
        name: asString(rec.name) ?? input.uri,
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(asString(rec.digest) === undefined ? {} : { digest: asString(rec.digest)! }),
        ...(asNumber(rec.size) === undefined ? {} : { size: asNumber(rec.size)! }),
      };
      const readRes = yield* rpcRequest(server, "resources/read", { uri: skill.uri }).pipe(
        Effect.orElseSucceed(() => ({ contents: [] })),
      );
      const firstContent = Array.isArray(readRes.contents)
        ? asRecord(readRes.contents[0])
        : undefined;
      const content = asString(firstContent?.text);
      return { skill, ...(content === undefined ? {} : { content }) };
    },
  );

  const listEvents: McpDirectClient["Service"]["listEvents"] = Effect.fn(
    "McpDirectClient.listEvents",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "events/list", {});
    const events: Array<McpEventTypeEntry> = [];
    for (const item of Array.isArray(res.events) ? res.events : []) {
      const rec = asRecord(item);
      const name = asString(rec?.name);
      if (rec === undefined || name === undefined) continue;
      events.push({
        name,
        ...(asString(rec.description) === undefined
          ? {}
          : { description: asString(rec.description)! }),
        ...(rec.inputSchema === undefined ? {} : { inputSchema: rec.inputSchema }),
      });
    }
    return { events };
  });

  const pollEvents: McpDirectClient["Service"]["pollEvents"] = Effect.fn(
    "McpDirectClient.pollEvents",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    const res = yield* rpcRequest(server, "events/poll", {
      event: input.event,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.arguments === undefined ? {} : { arguments: input.arguments }),
    });
    return {
      events: Array.isArray(res.events) ? res.events : [],
      ...(asString(res.nextCursor) === undefined ? {} : { nextCursor: asString(res.nextCursor)! }),
      ...(asNumber(res.pollIntervalMs) === undefined
        ? {}
        : { pollIntervalMs: asNumber(res.pollIntervalMs)! }),
    };
  });

  const getRoots: McpDirectClient["Service"]["getRoots"] = () =>
    Effect.sync(() => ({ roots: [...roots] }));

  const setRoots: McpDirectClient["Service"]["setRoots"] = (input) =>
    Effect.sync(() => {
      roots = [...input.roots];
      for (const handle of stdioHandles.values()) {
        if (!handle.connection.closed && !handle.discovered.stateless) {
          handle.connection.send({
            jsonrpc: "2.0",
            method: "notifications/roots/list_changed",
            params: {},
          });
        }
      }
      return { roots: [...roots] };
    });

  const setLogLevel: McpDirectClient["Service"]["setLogLevel"] = Effect.fn(
    "McpDirectClient.setLogLevel",
  )(function* (input) {
    const server = yield* resolveServer(input.server, input.projectId);
    logLevels.set(server.name, input.level);
    const discovered = discoveredCache.get(server.name);
    if (!discovered?.stateless) {
      yield* rpcRequest(server, "logging/setLevel", { level: input.level }).pipe(
        Effect.catchTags({
          McpClientError: (err) => (err.reason === "unsupported" ? Effect.void : Effect.fail(err)),
        }),
      );
    }
  });

  const listLogs: McpDirectClient["Service"]["listLogs"] = (input) =>
    Effect.sync(() => {
      if (input.server !== undefined) {
        return { logs: [...(logsByServer.get(input.server) ?? [])] };
      }
      const all: Array<McpLogEntry> = [];
      for (const bucket of logsByServer.values()) all.push(...bucket);
      all.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
      return { logs: all.slice(0, MAX_LOGS_PER_SERVER) };
    });

  const clearLogs: McpDirectClient["Service"]["clearLogs"] = (input) =>
    Effect.sync(() => {
      if (input.server !== undefined) logsByServer.delete(input.server);
      else logsByServer.clear();
    });

  const listSamplingRequests: McpDirectClient["Service"]["listSamplingRequests"] = () =>
    Effect.sync(() => ({
      requests: Array.from(pendingSampling.values()).map((item) => item.entry),
    }));

  const respondSamplingRequest: McpDirectClient["Service"]["respondSamplingRequest"] = Effect.fn(
    "McpDirectClient.respondSamplingRequest",
  )(function* (input) {
    const pending = pendingSampling.get(input.id);
    if (pending === undefined) {
      return yield* fail(
        "",
        "request-failed",
        "Sampling request was not found or already answered.",
      );
    }
    pendingSampling.delete(input.id);
    pending.resolve({
      approved: input.approved,
      ...(input.responseText === undefined ? {} : { responseText: input.responseText }),
      ...(input.model === undefined ? {} : { model: input.model }),
    });
    yield* Clock.currentTimeMillis;
  });

  return McpDirectClient.of({
    listServers,
    listTools,
    callTool,
    listResources,
    readResource,
    subscribeResource,
    unsubscribeResource,
    listResourceUpdates,
    listPrompts,
    getPrompt,
    complete,
    listTasks,
    getTask,
    updateTask,
    cancelTask,
    listSkills,
    getSkill,
    listEvents,
    pollEvents,
    getRoots,
    setRoots,
    setLogLevel,
    listLogs,
    clearLogs,
    listSamplingRequests,
    respondSamplingRequest,
  });
});

export const layer = Layer.effect(McpDirectClient, make).pipe(Layer.provide(FetchHttpClient.layer));
