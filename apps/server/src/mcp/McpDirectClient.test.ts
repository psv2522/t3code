// oxlint-disable effecttsgo/node-builtin-import -- the fake MCP server is a plain node:http server the client reaches over a real socket
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import { McpDirectClient, layer as mcpDirectClientLayer } from "./McpDirectClient.ts";

function startMockMcpServer(mode: "2026" | "2025") {
  const seenHeaders: Array<{
    method?: string | undefined;
    mcpMethod?: string | undefined;
    sessionId?: string | undefined;
  }> = [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw
        ? (JSON.parse(raw) as { id?: number; method: string; params?: Record<string, unknown> })
        : null;
      seenHeaders.push({
        method: body?.method,
        mcpMethod:
          typeof req.headers["mcp-method"] === "string" ? req.headers["mcp-method"] : undefined,
        sessionId:
          typeof req.headers["mcp-session-id"] === "string"
            ? req.headers["mcp-session-id"]
            : undefined,
      });

      const sendJson = (payload: unknown, extraHeaders?: Record<string, string>) => {
        res.writeHead(200, { "content-type": "application/json", ...extraHeaders });
        res.end(JSON.stringify(payload));
      };

      if (!body) {
        res.writeHead(202);
        res.end();
        return;
      }

      if (body.method === "server/discover") {
        if (mode === "2025") {
          sendJson({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: "Method not found" },
          });
          return;
        }
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersions: ["2026-07-28"],
            capabilities: {
              tools: {},
              resources: { subscribe: true },
              prompts: {},
              completions: {},
              logging: {},
              extensions: {
                "io.modelcontextprotocol/tasks": {},
                "io.modelcontextprotocol/skills": {},
                "io.modelcontextprotocol/events": {},
              },
            },
          },
        });
        return;
      }

      if (body.method === "initialize") {
        sendJson(
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-11-25",
              capabilities: { resources: { subscribe: true }, prompts: {}, logging: {} },
            },
          },
          { "mcp-session-id": "sess-1" },
        );
        return;
      }

      if (body.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }

      if (body.method === "prompts/list") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { prompts: [{ name: "review", description: "Review PR" }] },
        });
        return;
      }
      if (body.method === "prompts/get") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { messages: [{ role: "user", content: { type: "text", text: "Reviewing..." } }] },
        });
        return;
      }
      if (body.method === "completion/complete") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { completion: { values: ["main", "dev"] } },
        });
        return;
      }
      if (body.method === "resources/list") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { resources: [{ uri: "doc://readme", name: "README" }] },
        });
        return;
      }
      if (body.method === "resources/templates/list") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { resourceTemplates: [{ uriTemplate: "doc://{id}", name: "Doc" }] },
        });
        return;
      }
      if (body.method === "resources/read") {
        const uri = typeof body.params?.uri === "string" ? body.params.uri : "doc://readme";
        const text = uri === "skill://lint" ? "Run vp run check." : "Welcome";
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { contents: [{ uri, text }] },
        });
        return;
      }
      if (body.method === "tasks/list") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { tasks: [{ taskId: "t-1", status: "working" }] },
        });
        return;
      }
      if (body.method === "skills/list") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { skills: [{ uri: "skill://lint", name: "lint" }] },
        });
        return;
      }
      if (body.method === "skills/get") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { skill: { uri: "skill://lint", name: "lint" }, content: "Run vp run check." },
        });
        return;
      }
      if (body.method === "events/list") {
        sendJson({ jsonrpc: "2.0", id: body.id, result: { events: [{ name: "deploy" }] } });
        return;
      }
      if (body.method === "events/poll") {
        sendJson({
          jsonrpc: "2.0",
          id: body.id,
          result: { events: [{ ok: true }], nextCursor: "c2" },
        });
        return;
      }
      if (body.method === "logging/setLevel") {
        sendJson({ jsonrpc: "2.0", id: body.id, result: {} });
        return;
      }

      sendJson({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `Unknown: ${body.method}` },
      });
    });
  });

  return new Promise<{ url: string; seenHeaders: typeof seenHeaders; close: () => Promise<void> }>(
    (resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as NodeNet.AddressInfo;
        resolve({
          url: `http://127.0.0.1:${addr.port}/mcp`,
          seenHeaders,
          close: () => new Promise<void>((r) => server.close(() => r())),
        });
      });
    },
  );
}

const oauthLayer = McpClientOAuth.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-direct-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

function makeLayerForServers(
  servers: Record<string, { transport: { type: "http"; url: string }; enabled: true }>,
) {
  const settingsLayer = ServerSettingsService.layerTest({
    mcpServers: servers,
  });
  return mcpDirectClientLayer.pipe(Layer.provide(Layer.merge(settingsLayer, oauthLayer)));
}

describe("McpDirectClient", () => {
  it.effect(
    "supports 2026-07-28 stateless discovery, resources, prompts, completions, tasks, skills, events, and roots",
    () =>
      Effect.gen(function* () {
        const mock = yield* Effect.promise(() => startMockMcpServer("2026"));
        try {
          const result = yield* Effect.gen(function* () {
            const client = yield* McpDirectClient;
            const listed = yield* client.listServers({ refresh: true });
            const prompts = yield* client.listPrompts({ server: "demo" });
            const prompt = yield* client.getPrompt({ server: "demo", name: "review" });
            const completion = yield* client.complete({
              server: "demo",
              ref: { type: "ref/prompt", name: "review" },
              argument: { name: "branch", value: "m" },
            });
            const resources = yield* client.listResources({ server: "demo" });
            const read = yield* client.readResource({ server: "demo", uri: "doc://readme" });
            const tasks = yield* client.listTasks({ server: "demo" });
            const skills = yield* client.listSkills({ server: "demo" });
            const skill = yield* client.getSkill({ server: "demo", uri: "skill://lint" });
            const events = yield* client.listEvents({ server: "demo" });
            const polled = yield* client.pollEvents({ server: "demo", event: "deploy" });
            const roots = yield* client.setRoots({
              roots: [{ uri: "file:///tmp/demo", name: "demo" }],
            });
            return {
              listed,
              prompts,
              prompt,
              completion,
              resources,
              read,
              tasks,
              skills,
              skill,
              events,
              polled,
              roots,
            };
          }).pipe(
            Effect.provide(
              makeLayerForServers({
                demo: { transport: { type: "http", url: mock.url }, enabled: true },
              }),
            ),
          );

          assert.strictEqual(result.listed.servers[0]?.protocolVersion, "2026-07-28");
          assert.strictEqual(result.prompts.prompts[0]?.name, "review");
          assert.strictEqual(result.prompt.messages.length, 1);
          assert.deepStrictEqual(result.completion.values, ["main", "dev"]);
          assert.strictEqual(result.resources.resources[0]?.uri, "doc://readme");
          assert.strictEqual(result.resources.resourceTemplates[0]?.uriTemplate, "doc://{id}");
          assert.strictEqual(result.read.contents.length, 1);
          assert.strictEqual(result.tasks.tasks[0]?.taskId, "t-1");
          assert.strictEqual(result.skills.skills[0]?.name, "lint");
          assert.strictEqual(result.skill.content, "Run vp run check.");
          assert.strictEqual(result.events.events[0]?.name, "deploy");
          assert.strictEqual(result.polled.nextCursor, "c2");
          assert.strictEqual(result.roots.roots[0]?.uri, "file:///tmp/demo");
          assert.strictEqual(
            mock.seenHeaders.some(
              (h) => h.method === "prompts/list" && h.mcpMethod === "prompts/list",
            ),
            true,
          );
        } finally {
          yield* Effect.promise(() => mock.close());
        }
      }),
  );

  it.effect(
    "falls back to 2025-11-25 initialize + Mcp-Session-Id when server/discover is unsupported",
    () =>
      Effect.gen(function* () {
        const mock = yield* Effect.promise(() => startMockMcpServer("2025"));
        try {
          const result = yield* Effect.gen(function* () {
            const client = yield* McpDirectClient;
            const listed = yield* client.listServers({ refresh: true });
            const prompts = yield* client.listPrompts({ server: "legacy" });
            yield* client.setLogLevel({ server: "legacy", level: "debug" });
            return { listed, prompts };
          }).pipe(
            Effect.provide(
              makeLayerForServers({
                legacy: { transport: { type: "http", url: mock.url }, enabled: true },
              }),
            ),
          );

          assert.strictEqual(result.listed.servers[0]?.protocolVersion, "2025-11-25");
          assert.strictEqual(result.prompts.prompts[0]?.name, "review");
          assert.strictEqual(
            mock.seenHeaders.some((h) => h.method === "prompts/list" && h.sessionId === "sess-1"),
            true,
          );
        } finally {
          yield* Effect.promise(() => mock.close());
        }
      }),
  );
});
