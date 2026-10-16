import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";

const root = resolve(import.meta.dir, "..");
const dataDir = process.env.AITD_HOME ?? join(homedir(), ".config", "ai-tools-dashboard");
// Parent folder for sample workspaces (the sample action needs an existing parent).
mkdirSync(join(root, ".workspaces"), { recursive: true });
const port = Number(process.env.PORT ?? 4747);

const app = createApp({
  registryFile: process.env.AITD_REGISTRY ?? join(root, "registry", "tools.json"),
  dataDir,
  webDir: join(root, "web"),
});

// Loopback only: this dashboard executes local commands and must never be reachable from the network.
const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 30, fetch: app.fetch });

console.log(`\n  Leikhus  →  http://127.0.0.1:${server.port}/#token=${app.token}`);
console.log(`  Token file: ${join(dataDir, "token")} (0600). Open the link once; a session cookie is set.\n`);
