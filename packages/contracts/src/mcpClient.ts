import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const McpLogLevel = Schema.Literals([
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
]);
export type McpLogLevel = typeof McpLogLevel.Type;

export const McpClientErrorReason = Schema.Literals([
  "server-not-found",
  "server-disabled",
  "sign-in-required",
  "unsupported",
  "request-failed",
]);
export type McpClientErrorReason = typeof McpClientErrorReason.Type;

export class McpClientError extends Schema.TaggedError<McpClientError>()("McpClientError", {
  server: Schema.String,
  reason: McpClientErrorReason,
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    if (this.detail) return this.detail;
    switch (this.reason) {
      case "server-not-found":
        return `MCP server "${this.server}" was not found.`;
      case "server-disabled":
        return `MCP server "${this.server}" is disabled.`;
      case "sign-in-required":
        return `Sign in to "${this.server}" before using it.`;
      case "unsupported":
        return `"${this.server}" does not support that MCP feature.`;
      case "request-failed":
        return `MCP request to "${this.server}" failed.`;
    }
  }
}

export const McpServerCapabilitiesSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  transport: Schema.Literals(["http", "stdio"]),
  protocolVersion: Schema.optional(Schema.String),
  tools: Schema.Boolean,
  resources: Schema.Boolean,
  resourceSubscriptions: Schema.Boolean,
  prompts: Schema.Boolean,
  completions: Schema.Boolean,
  logging: Schema.Boolean,
  extensions: Schema.Struct({
    tasks: Schema.Boolean,
    skills: Schema.Boolean,
    events: Schema.Boolean,
    ui: Schema.Boolean,
  }),
  logLevel: Schema.optional(McpLogLevel),
  subscribedUris: Schema.Array(Schema.String),
  logCount: Schema.Number,
  pendingSamplingCount: Schema.Number,
  error: Schema.optional(Schema.String),
});
export type McpServerCapabilitiesSummary = typeof McpServerCapabilitiesSummary.Type;

export const McpClientTargetInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
});
export type McpClientTargetInput = typeof McpClientTargetInput.Type;

export const McpClientListServersInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  refresh: Schema.optional(Schema.Boolean),
});
export type McpClientListServersInput = typeof McpClientListServersInput.Type;

export const McpClientListServersResult = Schema.Struct({
  servers: Schema.Array(McpServerCapabilitiesSummary),
});
export type McpClientListServersResult = typeof McpClientListServersResult.Type;

export const McpResourceEntry = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
});
export type McpResourceEntry = typeof McpResourceEntry.Type;

export const McpResourceTemplateEntry = Schema.Struct({
  uriTemplate: Schema.String,
  name: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
});
export type McpResourceTemplateEntry = typeof McpResourceTemplateEntry.Type;

export const McpClientListResourcesInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  cursor: Schema.optional(Schema.String),
});
export type McpClientListResourcesInput = typeof McpClientListResourcesInput.Type;

export const McpClientListResourcesResult = Schema.Struct({
  resources: Schema.Array(McpResourceEntry),
  resourceTemplates: Schema.Array(McpResourceTemplateEntry),
  nextCursor: Schema.optional(Schema.String),
});
export type McpClientListResourcesResult = typeof McpClientListResourcesResult.Type;

export const McpClientReadResourceInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  uri: TrimmedNonEmptyString,
});
export type McpClientReadResourceInput = typeof McpClientReadResourceInput.Type;

export const McpClientReadResourceResult = Schema.Struct({
  contents: Schema.Array(Schema.Unknown),
});
export type McpClientReadResourceResult = typeof McpClientReadResourceResult.Type;

export const McpClientResourceSubscriptionInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  uri: TrimmedNonEmptyString,
});
export type McpClientResourceSubscriptionInput = typeof McpClientResourceSubscriptionInput.Type;

export const McpPromptArgument = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
export type McpPromptArgument = typeof McpPromptArgument.Type;

export const McpPromptEntry = Schema.Struct({
  name: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Array(McpPromptArgument)),
});
export type McpPromptEntry = typeof McpPromptEntry.Type;

export const McpClientListPromptsInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  cursor: Schema.optional(Schema.String),
});
export type McpClientListPromptsInput = typeof McpClientListPromptsInput.Type;

export const McpClientListPromptsResult = Schema.Struct({
  prompts: Schema.Array(McpPromptEntry),
  nextCursor: Schema.optional(Schema.String),
});
export type McpClientListPromptsResult = typeof McpClientListPromptsResult.Type;

export const McpClientGetPromptInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  name: TrimmedNonEmptyString,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type McpClientGetPromptInput = typeof McpClientGetPromptInput.Type;

export const McpClientGetPromptResult = Schema.Struct({
  description: Schema.optional(Schema.String),
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.String,
      content: Schema.Unknown,
    }),
  ),
});
export type McpClientGetPromptResult = typeof McpClientGetPromptResult.Type;

export const McpClientCompleteInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  ref: Schema.Union([
    Schema.Struct({ type: Schema.Literal("ref/prompt"), name: TrimmedNonEmptyString }),
    Schema.Struct({ type: Schema.Literal("ref/resource"), uri: TrimmedNonEmptyString }),
  ]),
  argument: Schema.Struct({
    name: TrimmedNonEmptyString,
    value: Schema.String,
  }),
  context: Schema.optional(
    Schema.Struct({
      arguments: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
});
export type McpClientCompleteInput = typeof McpClientCompleteInput.Type;

export const McpClientCompleteResult = Schema.Struct({
  values: Schema.Array(Schema.String),
  total: Schema.optional(Schema.Number),
  hasMore: Schema.optional(Schema.Boolean),
});
export type McpClientCompleteResult = typeof McpClientCompleteResult.Type;

export const McpTaskEntry = Schema.Struct({
  taskId: Schema.String,
  status: Schema.String,
  statusMessage: Schema.optional(Schema.String),
  createdAt: Schema.optional(Schema.String),
  lastUpdatedAt: Schema.optional(Schema.String),
  pollIntervalMs: Schema.optional(Schema.Number),
  result: Schema.optional(Schema.Unknown),
  inputRequests: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type McpTaskEntry = typeof McpTaskEntry.Type;

export const McpClientListTasksResult = Schema.Struct({
  tasks: Schema.Array(McpTaskEntry),
});
export type McpClientListTasksResult = typeof McpClientListTasksResult.Type;

export const McpClientTaskInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  taskId: TrimmedNonEmptyString,
});
export type McpClientTaskInput = typeof McpClientTaskInput.Type;

export const McpClientUpdateTaskInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  taskId: TrimmedNonEmptyString,
  inputResponses: Schema.Record(Schema.String, Schema.Unknown),
});
export type McpClientUpdateTaskInput = typeof McpClientUpdateTaskInput.Type;

export const McpSkillEntry = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  digest: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
});
export type McpSkillEntry = typeof McpSkillEntry.Type;

export const McpClientListSkillsResult = Schema.Struct({
  skills: Schema.Array(McpSkillEntry),
});
export type McpClientListSkillsResult = typeof McpClientListSkillsResult.Type;

export const McpClientGetSkillInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  uri: TrimmedNonEmptyString,
});
export type McpClientGetSkillInput = typeof McpClientGetSkillInput.Type;

export const McpClientGetSkillResult = Schema.Struct({
  skill: McpSkillEntry,
  content: Schema.optional(Schema.String),
});
export type McpClientGetSkillResult = typeof McpClientGetSkillResult.Type;

export const McpEventTypeEntry = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  inputSchema: Schema.optional(Schema.Unknown),
});
export type McpEventTypeEntry = typeof McpEventTypeEntry.Type;

export const McpClientListEventsResult = Schema.Struct({
  events: Schema.Array(McpEventTypeEntry),
});
export type McpClientListEventsResult = typeof McpClientListEventsResult.Type;

export const McpClientPollEventsInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  event: TrimmedNonEmptyString,
  cursor: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type McpClientPollEventsInput = typeof McpClientPollEventsInput.Type;

export const McpClientPollEventsResult = Schema.Struct({
  events: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String),
  pollIntervalMs: Schema.optional(Schema.Number),
});
export type McpClientPollEventsResult = typeof McpClientPollEventsResult.Type;

export const McpRootEntry = Schema.Struct({
  uri: TrimmedNonEmptyString,
  name: Schema.optional(Schema.String),
});
export type McpRootEntry = typeof McpRootEntry.Type;

export const McpClientRootsResult = Schema.Struct({
  roots: Schema.Array(McpRootEntry),
});
export type McpClientRootsResult = typeof McpClientRootsResult.Type;

export const McpClientSetRootsInput = Schema.Struct({
  roots: Schema.Array(McpRootEntry),
});
export type McpClientSetRootsInput = typeof McpClientSetRootsInput.Type;

export const McpLogEntry = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  level: Schema.String,
  logger: Schema.optional(Schema.String),
  data: Schema.Unknown,
  receivedAt: Schema.String,
});
export type McpLogEntry = typeof McpLogEntry.Type;

export const McpClientSetLogLevelInput = Schema.Struct({
  server: TrimmedNonEmptyString,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  level: McpLogLevel,
});
export type McpClientSetLogLevelInput = typeof McpClientSetLogLevelInput.Type;

export const McpClientListLogsInput = Schema.Struct({
  server: Schema.optional(TrimmedNonEmptyString),
});
export type McpClientListLogsInput = typeof McpClientListLogsInput.Type;

export const McpClientListLogsResult = Schema.Struct({
  logs: Schema.Array(McpLogEntry),
});
export type McpClientListLogsResult = typeof McpClientListLogsResult.Type;

export const McpSamplingRequestEntry = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  messages: Schema.Array(Schema.Unknown),
  systemPrompt: Schema.optional(Schema.String),
  modelPreferences: Schema.optional(Schema.Unknown),
  maxTokens: Schema.optional(Schema.Number),
  receivedAt: Schema.String,
});
export type McpSamplingRequestEntry = typeof McpSamplingRequestEntry.Type;

export const McpClientListSamplingResult = Schema.Struct({
  requests: Schema.Array(McpSamplingRequestEntry),
});
export type McpClientListSamplingResult = typeof McpClientListSamplingResult.Type;

export const McpClientRespondSamplingInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  approved: Schema.Boolean,
  responseText: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
});
export type McpClientRespondSamplingInput = typeof McpClientRespondSamplingInput.Type;

export const McpResourceNotificationEntry = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  uri: Schema.String,
  receivedAt: Schema.String,
});
export type McpResourceNotificationEntry = typeof McpResourceNotificationEntry.Type;

export const McpClientListResourceUpdatesResult = Schema.Struct({
  updates: Schema.Array(McpResourceNotificationEntry),
});
export type McpClientListResourceUpdatesResult = typeof McpClientListResourceUpdatesResult.Type;
