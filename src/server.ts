import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createRuntime } from "./runtime.js";

export async function startServer(): Promise<void> {
  const config = loadConfig();
  const runtime = await createRuntime(config);
  const app = buildApp({
    ...runtime.appDependencies,
    staticRoot: resolve(process.cwd(), "dist/public"),
    // MCP answers call an account stale once its last good sync is older than
    // four sync intervals (24 hours at the default six-hour interval).
    mcp: { staleAfterMs: 4 * config.syncIntervalMs },
  });
  await app.listen({ host: "0.0.0.0", port: config.port });

  const shutdown = async () => {
    await app.close();
    await runtime.close();
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await startServer().catch(() => {
    console.error("analytics web failed to start");
    process.exitCode = 1;
  });
}
