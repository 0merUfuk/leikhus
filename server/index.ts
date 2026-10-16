import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { createApp } from "./app.ts";

const root = resolve(import.meta.dir, "..");
const dataDir = process.env.AITD_HOME ?? join(homedir(), ".config", "ai-tools-dashboard");
const port = Number(process.env.PORT ?? 4747);

const app = createApp({
  registryFile: process.env.AITD_REGISTRY ?? join(root, "registry", "tools.json"),
  dataDir,
  webDir: join(root, "web"),
});

// Loopback only: this dashboard executes local commands and must never be reachable from the network.
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 30, fetch: app.fetch });

console.log(`\n  AI Tools Dashboard  →  http://127.0.0.1:${server.port}/#token=${app.token}`);
console.log(`  Token file: ${join(dataDir, "token")} (0600). Open the link once; a session cookie is set.\n`);
