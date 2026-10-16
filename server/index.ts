import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";

const root = resolve(import.meta.dir, "..");
const dataDir = process.env.LEIKHUS_HOME ?? process.env.AITD_HOME ?? join(homedir(), ".config", "leikhus");
const port = Number(process.env.PORT ?? 4747);

const host = process.env.LEIKHUS_HOST ?? "127.0.0.1";
const loopback = /^(127\.0\.0\.1|localhost|::1)$/.test(host);
const hostedToken = process.env.LEIKHUS_TOKEN;
// Hosted mode: reachable from the network, so a strong token is mandatory.
if (!loopback && (!hostedToken || hostedToken.length < 32)) {
  console.error("LEIKHUS_HOST is not loopback: set LEIKHUS_TOKEN to a random value of at least 32 characters.");
  process.exit(1);
}
const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const workspacesDir = process.env.LEIKHUS_WORKSPACES ?? join(root, ".workspaces");
mkdirSync(workspacesDir, { recursive: true });

const app = createApp({
  registryFile: process.env.LEIKHUS_REGISTRY ?? process.env.AITD_REGISTRY ?? join(root, "registry", "tools.json"),
  dataDir,
  webDir: join(root, "web"),
  token: hostedToken,
  roots: list(process.env.LEIKHUS_ROOTS),
  workspacesDir,
  allowedHosts: list(process.env.LEIKHUS_ALLOWED_HOSTS),
});

// Default is loopback only: this dashboard executes commands and must not be reachable from the network
// unless you opt in (hosted mode) with a strong token.
const server = Bun.serve({ hostname: host, port, idleTimeout: 30, fetch: app.fetch });

if (loopback) {
  console.log(`\n  Leikhus  →  http://127.0.0.1:${server.port}/#token=${app.token}`);
  console.log(`  Token file: ${join(dataDir, "token")} (0600). Open the link once; a session cookie is set.\n`);
} else console.log(`\n  Leikhus (hosted mode) listening on ${host}:${server.port}\n`);
