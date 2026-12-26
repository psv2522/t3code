// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- local HTTP proxy and MCP server for sandboxed eval samples, outside Effect services
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeStream from "node:stream";
import type * as NodeStreamWeb from "node:stream/web";

import type { AdvertisedTool } from "./kit.ts";

export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}
export type CallTool = (name: string, input: unknown) => Promise<ToolResult>;

const UPSTREAM = (process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com").replace(/\/$/, "");
const credentials = (): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const line of (process.env.ANTHROPIC_CUSTOM_HEADERS ?? "").split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0)
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  const token = process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (token !== undefined) headers.authorization ??= `Bearer ${token}`;
  if (process.env.ANTHROPIC_API_KEY !== undefined)
    headers["x-api-key"] ??= process.env.ANTHROPIC_API_KEY;
  return headers;
};

/** Calls the Messages API with the runner's own login. */
export const callModel = (path: string, init: RequestInit & { readonly duplex?: "half" }) => {
  const headers = new Headers(init.headers);
  for (const name of ["authorization", "x-api-key"]) headers.delete(name);
  for (const [name, value] of Object.entries(credentials())) headers.set(name, value);
  return fetch(`${UPSTREAM}${path}`, { ...init, headers });
};

const readBody = async (request: NodeHttp.IncomingMessage) => {
  const chunks: Array<Buffer> = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/**
 * The one address a sandbox can reach. `/model` forwards to the model API and adds the login, so
 * no credential enters a sandbox. `/mcp/<sample>` is that sample's T3 MCP server.
 */
export async function startServer(tools: ReadonlyArray<AdvertisedTool>) {
  const samples = new Map<string, CallTool>();

  const answerMcp = async (callTool: CallTool, message: Record<string, unknown>) => {
    const params = (message.params ?? {}) as Record<string, unknown>;
    switch (message.method) {
      case "initialize":
        return {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "T3 Code", version: "0.0.0" },
        };
      case "ping":
        return {};
      case "tools/list":
        return { tools };
      case "tools/call": {
        const result = await callTool(String(params.name), params.arguments ?? {});
        return { content: [{ type: "text", text: result.text }], isError: result.isError };
      }
      default:
        return undefined;
    }
  };

  const server = NodeHttp.createServer((request, response) => {
    const url = request.url ?? "/";
    const handle = async () => {
      if (url.startsWith("/model/")) {
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers))
          if (!["host", "connection", "content-length", "accept-encoding"].includes(name))
            headers.set(name, String(value));
        const body = await readBody(request);
        const upstream = await callModel(url.slice("/model".length), {
          method: request.method ?? "GET",
          headers,
          ...(body.length === 0 ? {} : { body: new Uint8Array(body) }),
        });
        const reply = Object.fromEntries(
          [...upstream.headers].filter(
            ([name]) =>
              !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(
                name,
              ),
          ),
        );
        response.writeHead(upstream.status, reply);
        if (upstream.body === null) return void response.end();
        const stream = NodeStream.Readable.fromWeb(upstream.body as NodeStreamWeb.ReadableStream);
        stream.on("error", () => response.destroy());
        response.on("close", () => stream.destroy());
        return void stream.pipe(response);
      }
      const callTool = samples.get(url.replace(/^\/mcp\//, ""));
      if (callTool === undefined || request.method !== "POST")
        return void response.writeHead(callTool === undefined ? 404 : 405).end();
      const message = JSON.parse((await readBody(request)).toString("utf8")) as Record<
        string,
        unknown
      >;
      if (message.id === undefined) return void response.writeHead(202).end();
      const result = await answerMcp(callTool, message);
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          ...(result === undefined
            ? { error: { code: -32601, message: "Method not found" } }
            : { result }),
        }),
      );
    };
    handle().catch((cause: unknown) => {
      if (!response.headersSent) response.writeHead(502);
      response.end(String(cause));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    port,
    addSample: (id: string, callTool: CallTool) => {
      samples.set(id, callTool);
      return `http://127.0.0.1:${port}/mcp/${id}`;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
export type EvalServer = Awaited<ReturnType<typeof startServer>>;
