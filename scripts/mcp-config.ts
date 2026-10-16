// Prints ready-to-paste MCP setup for this clone: bun run mcp:config [workspace-folder]
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const bun = Bun.which("bun") ?? process.execPath; // stable path, survives bun upgrades
const ws = process.argv[2] ? resolve(process.argv[2]) : `${root}/.workspaces/sample`;
const script = `${root}/server/mcp.ts`;

console.log(`Leikhus MCP setup (workspace: ${ws})\n`);
console.log(`Claude Code:\n  claude mcp add leikhus -e LEIKHUS_WORKSPACE=${ws} -- ${bun} ${script}\n`);
console.log(`Codex (~/.codex/config.toml):\n  [mcp_servers.leikhus]\n  command = "${bun}"\n  args = ["${script}"]\n  env = { LEIKHUS_WORKSPACE = "${ws}" }\n`);
console.log(`Claude Desktop (claude_desktop_config.json, under "mcpServers"):\n  "leikhus": { "command": "${bun}", "args": ["${script}"], "env": { "LEIKHUS_WORKSPACE": "${ws}" } }\n`);
console.log("Read tools only by default. Add LEIKHUS_MCP_WRITE=1 to the env to also allow tools that change files.");
