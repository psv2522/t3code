import { createMcpClientEnvironmentAtoms } from "@t3tools/client-runtime/state/mcp-client";

import { connectionAtomRuntime } from "../connection/runtime";

export const mcpClientEnvironment = createMcpClientEnvironmentAtoms(connectionAtomRuntime);
